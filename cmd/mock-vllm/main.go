package main

import (
	"encoding/json"
	"fmt"
	"log"
	"math/rand"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/vokythoai/chatbot-scale-lab/internal/prom"
	"github.com/vokythoai/chatbot-scale-lab/internal/servicekit"
)

type chatRequest struct {
	Prompt    string `json:"prompt"`
	MaxTokens int    `json:"max_tokens"`
	Stream    bool   `json:"stream"`
	UserID    string `json:"user_id"`
}

type chatResponse struct {
	Model    string  `json:"model"`
	Pod      string  `json:"pod"`
	Reply    string  `json:"reply"`
	Tokens   int     `json:"tokens"`
	TTFTMs   float64 `json:"ttft_ms"`
	TotalMs  float64 `json:"total_ms"`
	QueuedMs float64 `json:"queued_ms"`
}

func main() {
	port := servicekit.EnvStr("PORT", "8000")
	podName := servicekit.EnvStr("HOSTNAME", "mock-vllm-local")
	maxBatch := servicekit.EnvInt("MAX_CONCURRENT_BATCH", 4)
	baseTTFTMs := servicekit.EnvInt("BASE_TTFT_MS", 350)
	tokenIntervalMs := servicekit.EnvInt("TOKEN_INTERVAL_MS", 45)
	defaultTokens := servicekit.EnvInt("DEFAULT_TOKENS", 36)
	startupDelaySec := servicekit.EnvInt("MODEL_LOAD_DELAY_SEC", 0)

	var ready atomic.Bool
	if startupDelaySec > 0 {
		log.Printf("[mock-vllm] simulating model weight load into VRAM (%ds)...", startupDelaySec)
		time.Sleep(time.Duration(startupDelaySec) * time.Second)
	}
	ready.Store(true)

	reg := prom.NewRegistry(map[string]string{
		"pod":   podName,
		"model": "llama-3.1-8b-mock",
	})

	gWaitingColon := reg.RegisterGauge(prom.NewGauge("vllm:num_requests_waiting", "Number of requests waiting in vLLM scheduler queue"))
	gRunningColon := reg.RegisterGauge(prom.NewGauge("vllm:num_requests_running", "Number of requests currently running in active continuous batch"))
	gKVCacheColon := reg.RegisterGauge(prom.NewGauge("vllm:kv_cache_usage_perc", "GPU KV-cache usage fraction (0..1)"))
	gWaiting := reg.RegisterGauge(prom.NewGauge("vllm_num_requests_waiting", "Alias of vllm:num_requests_waiting"))
	gRunning := reg.RegisterGauge(prom.NewGauge("vllm_num_requests_running", "Alias of vllm:num_requests_running"))
	gKVCache := reg.RegisterGauge(prom.NewGauge("vllm_kv_cache_usage_perc", "Alias of vllm:kv_cache_usage_perc"))
	gTTFT := reg.RegisterGauge(prom.NewGauge("vllm_time_to_first_token_seconds_avg", "Rolling average TTFT in seconds"))
	gGPUUtil := reg.RegisterGauge(prom.NewGauge("dcgm_gpu_utilization_perc", "Simulated GPU utilization (stays ~92% during continuous batching)"))
	gCPUUtil := reg.RegisterGauge(prom.NewGauge("chatbot_pod_cpu_ratio", "Simulated pod CPU ratio (stays low ~0.08-0.14 on I/O & GPU offload)"))
	cTokens := reg.RegisterCounter(prom.NewCounter("vllm_tokens_generated_total", "Total generated output tokens"))
	cReqs := reg.RegisterCounter(prom.NewCounter("vllm_requests_total", "Total completed inference requests"))

	gCPUUtil.Set(0.09)
	slots := make(chan struct{}, maxBatch)

	var (
		mu      sync.Mutex
		waiting int
		running int
		emaTTFT = float64(baseTTFTMs) / 1000.0
	)

	updateGauges := func() {
		gWaitingColon.Set(float64(waiting))
		gWaiting.Set(float64(waiting))
		gRunningColon.Set(float64(running))
		gRunning.Set(float64(running))

		kv := 0.12 + (float64(running)/float64(maxBatch))*0.76 + float64(waiting)*0.03
		if kv > 0.99 {
			kv = 0.99
		}
		if running == 0 && waiting == 0 {
			kv = 0.08
		}
		gKVCacheColon.Set(kv)
		gKVCache.Set(kv)

		if running > 0 {
			gGPUUtil.Set(90 + float64(running)*2.0)
			gCPUUtil.Set(0.11 + float64(running)*0.008)
		} else {
			gGPUUtil.Set(4.0)
			gCPUUtil.Set(0.06)
		}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if !ready.Load() {
			http.Error(w, "draining", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})

	mux.HandleFunc("/metrics", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		reg.WriteText(w)
	})

	mux.HandleFunc("/v1/chat/completions", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
		var req chatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":"invalid JSON request body"}`))
			return
		}
		if req.MaxTokens <= 0 {
			req.MaxTokens = defaultTokens
		}
		if req.MaxTokens > 128 {
			req.MaxTokens = 128
		}

		enqueuedAt := time.Now()
		mu.Lock()
		waiting++
		updateGauges()
		mu.Unlock()

		select {
		case slots <- struct{}{}:
		case <-r.Context().Done():
			mu.Lock()
			waiting--
			updateGauges()
			mu.Unlock()
			http.Error(w, "client canceled while queued", http.StatusRequestTimeout)
			return
		}

		queuedDur := time.Since(enqueuedAt)
		mu.Lock()
		waiting--
		running++
		batchLoad := running
		updateGauges()
		mu.Unlock()

		defer func() {
			<-slots
			mu.Lock()
			running--
			updateGauges()
			mu.Unlock()
		}()

		prefillMs := baseTTFTMs + (batchLoad-1)*90 + rand.Intn(80)
		select {
		case <-time.After(time.Duration(prefillMs) * time.Millisecond):
		case <-r.Context().Done():
			return
		}

		ttft := time.Since(enqueuedAt)
		mu.Lock()
		emaTTFT = emaTTFT*0.7 + ttft.Seconds()*0.3
		gTTFT.Set(emaTTFT)
		mu.Unlock()

		words := buildMockTokens(req.Prompt, req.MaxTokens)

		if req.Stream {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("Connection", "keep-alive")
			flusher, _ := w.(http.Flusher)

			for i, tok := range words {
				select {
				case <-r.Context().Done():
					return
				case <-time.After(time.Duration(tokenIntervalMs+rand.Intn(20)) * time.Millisecond):
				}
				cTokens.Inc()
				chunk := fmt.Sprintf(`{"pod":%q,"index":%d,"delta":%q}`, podName, i, tok+" ")
				fmt.Fprintf(w, "data: %s\n\n", chunk)
				if flusher != nil {
					flusher.Flush()
				}
			}
			fmt.Fprint(w, "data: [DONE]\n\n")
			if flusher != nil {
				flusher.Flush()
			}
			cReqs.Inc()
			return
		}

		decodeDur := time.Duration(len(words)*tokenIntervalMs) * time.Millisecond
		select {
		case <-time.After(decodeDur):
		case <-r.Context().Done():
			return
		}
		cTokens.Add(uint64(len(words)))
		cReqs.Inc()

		resp := chatResponse{
			Model:    "llama-3.1-8b-mock",
			Pod:      podName,
			Reply:    strings.Join(words, " "),
			Tokens:   len(words),
			TTFTMs:   float64(ttft.Milliseconds()),
			TotalMs:  float64(time.Since(enqueuedAt).Milliseconds()),
			QueuedMs: float64(queuedDur.Milliseconds()),
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(resp)
	})

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	log.Printf("[mock-vllm] pod=%s listening on :%s (maxBatch=%d, baseTTFT=%dms)", podName, port, maxBatch, baseTTFTMs)
	servicekit.ServeWithGracefulShutdown(srv, &ready, "mock-vllm", 35*time.Second, nil)
}

func buildMockTokens(_ string, count int) []string {
	base := []string{
		"KEDA", "scales", "AI", "chatbots", "using", "real", "demand", "signals",
		"like", "queue", "depth", "and", "vLLM", "waiting", "requests", "rather",
		"than", "misleading", "CPU", "or", "GPU", "utilization", "percentages.",
		"Decoupling", "WebSocket", "gateways", "from", "async", "workers", "protects",
		"live", "sessions", "while", "preserving", "KV-cache", "efficiency.",
	}
	out := make([]string, 0, count)
	for i := 0; i < count; i++ {
		out = append(out, base[i%len(base)])
	}
	return out
}
