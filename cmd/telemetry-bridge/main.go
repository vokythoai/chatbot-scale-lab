package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/vokythoai/chatbot-scale-lab/internal/servicekit"
)

// LiveTelemetry matches the contract expected by visualizer-3d when switched to LIVE K8S mode.
type LiveTelemetry struct {
	Connected       bool          `json:"connected"`
	Timestamp       int64         `json:"timestamp"`
	Namespace       string        `json:"namespace"`
	ActiveStage     int           `json:"activeStage"`
	QueueDepth      int           `json:"queueDepth"`
	StreamLag       int           `json:"streamLag"`
	StreamPending   int           `json:"streamPending"`
	VllmWaiting     float64       `json:"vllmWaiting"`
	VllmRunning     float64       `json:"vllmRunning"`
	VllmKVCache     float64       `json:"vllmKvCache"`
	VllmTTFTMs      float64       `json:"vllmTtftMs"`
	InflightUsers   float64       `json:"inflightUsers"`
	APIInflight     float64       `json:"apiInflight"`
	GatewayStreams  float64       `json:"gatewayStreams"`
	WorkerActive    float64       `json:"workerActiveJobs"`
	AvgPodCPUPerc   float64       `json:"avgPodCpuPerc"`
	DesiredReplicas int           `json:"desiredReplicas"`
	PausePodsActive int           `json:"pausePodsActive"`
	PausePodsEvict  int           `json:"pausePodsPending"`
	CacheHitRate    float64       `json:"cacheHitRate"`
	BlockedCount    float64       `json:"blockedCount"`
	RateLimitCount  float64       `json:"rateLimitCount"`
	Pods            []PodState    `json:"pods"`
	Deployments     []DeployState `json:"deployments"`
}

type PodState struct {
	Name  string `json:"name"`
	Role  string `json:"role"`
	Phase string `json:"phase"`
}

// DeployState is the desired and ready replica count of one Deployment in the namespace.
type DeployState struct {
	Name    string `json:"name"`
	Desired int    `json:"desired"`
	Ready   int    `json:"ready"`
}

func safeFloat(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return v
}

var allowedCORSOrigins = func() map[string]bool {
	m := map[string]bool{
		"http://localhost:5180":       true,
		"http://127.0.0.1:5180":       true,
		"https://vokythoai.github.io": true,
	}
	if extra := os.Getenv("ALLOWED_ORIGIN"); extra != "" {
		m[extra] = true
	}
	return m
}()

func setCORS(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if allowedCORSOrigins[origin] {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Vary", "Origin")
		w.Header().Set("Access-Control-Allow-Methods", "GET, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.Header().Set("Access-Control-Allow-Private-Network", "true")
	}
}

func main() {
	bindAddr := servicekit.EnvStr("BIND_ADDR", "127.0.0.1:8090")
	ns := servicekit.EnvStr("K8S_NAMESPACE", "chatbot-lab")
	promURL := servicekit.EnvStr("PROMETHEUS_URL", "http://localhost:9090")
	redisAddr := servicekit.EnvStr("REDIS_ADDR", "localhost:6379")
	streamName := servicekit.EnvStr("REDIS_STREAM", "chat:jobs")
	groupName := servicekit.EnvStr("REDIS_GROUP", "rag-workers")

	rdb := redis.NewClient(&redis.Options{Addr: redisAddr})
	httpClient := &http.Client{Timeout: 1500 * time.Millisecond}

	var (
		mu   sync.RWMutex
		last = LiveTelemetry{Namespace: ns, ActiveStage: 1, Pods: []PodState{}}
	)

	go func() {
		ticker := time.NewTicker(2 * time.Second)
		defer ticker.Stop()
		for {
			snap := collectSnapshot(ns, promURL, streamName, groupName, rdb, httpClient)
			mu.Lock()
			last = snap
			mu.Unlock()
			<-ticker.C
		}
	}()

	mux := http.NewServeMux()
	mux.HandleFunc("/api/telemetry", func(w http.ResponseWriter, r *http.Request) {
		setCORS(w, r)
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		mu.RLock()
		snap := last
		mu.RUnlock()
		_ = json.NewEncoder(w).Encode(snap)
	})

	mux.HandleFunc("/api/events", func(w http.ResponseWriter, r *http.Request) {
		setCORS(w, r)
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		flusher, _ := w.(http.Flusher)

		ticker := time.NewTicker(2 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case <-ticker.C:
				mu.RLock()
				b, err := json.Marshal(last)
				mu.RUnlock()
				if err != nil {
					continue
				}
				fmt.Fprintf(w, "data: %s\n\n", b)
				if flusher != nil {
					flusher.Flush()
				}
			}
		}
	})

	srv := &http.Server{
		Addr:              bindAddr,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
		// WriteTimeout intentionally omitted so long-lived /api/events SSE streams stay open
	}

	log.Printf("[telemetry-bridge] listening on http://%s (ns=%s, prom=%s, redis=%s)", bindAddr, ns, promURL, redisAddr)
	log.Fatal(srv.ListenAndServe())
}

func collectSnapshot(ns, promURL, streamName, groupName string, rdb *redis.Client, hc *http.Client) LiveTelemetry {
	out := LiveTelemetry{
		Timestamp:   time.Now().UnixMilli(),
		Namespace:   ns,
		ActiveStage: 1,
		Pods:        []PodState{},
		Deployments: []DeployState{},
	}

	// 1. Poll Pods via kubectl (dedicated context)
	k8sCtx, k8sCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer k8sCancel()

	hasGuardrailsEnv := false
	hasWsGateway := false
	if raw, err := exec.CommandContext(k8sCtx, "kubectl", "get", "pods", "-n", ns, "-o", "json").Output(); err == nil {
		out.Connected = true
		var list struct {
			Items []struct {
				Metadata struct {
					Name              string            `json:"name"`
					Labels            map[string]string `json:"labels"`
					DeletionTimestamp *string           `json:"deletionTimestamp"`
				} `json:"metadata"`
				Spec struct {
					Containers []struct {
						Env []struct {
							Name  string `json:"name"`
							Value string `json:"value"`
						} `json:"env"`
					} `json:"containers"`
				} `json:"spec"`
				Status struct {
					Phase             string `json:"phase"`
					ContainerStatuses []struct {
						Ready bool `json:"ready"`
					} `json:"containerStatuses"`
				} `json:"status"`
			} `json:"items"`
		}
		if json.Unmarshal(raw, &list) == nil {
			for _, it := range list.Items {
				role := it.Metadata.Labels["app"]
				if role == "" {
					role = "workload"
				}
				if role == "redis" || role == "prometheus" || role == "floci" || role == "postgres" {
					continue
				}
				for _, c := range it.Spec.Containers {
					for _, e := range c.Env {
						if e.Name == "ENABLE_GUARDRAILS" && strings.EqualFold(e.Value, "true") {
							hasGuardrailsEnv = true
						}
					}
				}
				phase := it.Status.Phase
				allReady := len(it.Status.ContainerStatuses) > 0
				for _, cs := range it.Status.ContainerStatuses {
					if !cs.Ready {
						allReady = false
					}
				}
				if it.Metadata.DeletionTimestamp != nil {
					phase = "Terminating"
				} else if phase == "Running" && !allReady {
					phase = "ContainerCreating"
				}

				if strings.Contains(role, "overprovision") || strings.Contains(it.Metadata.Name, "pause") {
					if phase == "Running" {
						out.PausePodsActive++
					} else {
						out.PausePodsEvict++
					}
					continue
				}
				if role == "ws-gateway" {
					hasWsGateway = true
				}
				out.Pods = append(out.Pods, PodState{
					Name:  it.Metadata.Name,
					Role:  role,
					Phase: phase,
				})
				if phase != "Terminating" {
					out.DesiredReplicas++
				}
			}
		}
	}

	// Detect active stage cleanly from cluster state (never sticky on cumulative metrics)
	if hasGuardrailsEnv {
		out.ActiveStage = 5
	} else if out.PausePodsActive > 0 || out.PausePodsEvict > 0 {
		out.ActiveStage = 4
	} else if hasWsGateway {
		out.ActiveStage = 3
	} else if out.Connected {
		// Check if Stage 2 HTTPScaledObject exists and is non-empty
		if rawHso, err := exec.CommandContext(k8sCtx, "kubectl", "get", "httpscaledobject", "-n", ns, "--no-headers").Output(); err == nil && len(strings.TrimSpace(string(rawHso))) > 0 {
			out.ActiveStage = 2
		}
	}

	// Desired and ready replicas per Deployment, so the visualizer can show scale-up in progress.
	if out.Connected {
		if raw, err := exec.CommandContext(k8sCtx, "kubectl", "get", "deployments", "-n", ns, "-o", "json").Output(); err == nil {
			var list struct {
				Items []struct {
					Metadata struct {
						Name string `json:"name"`
					} `json:"metadata"`
					Spec struct {
						Replicas *int `json:"replicas"`
					} `json:"spec"`
					Status struct {
						ReadyReplicas int `json:"readyReplicas"`
					} `json:"status"`
				} `json:"items"`
			}
			if json.Unmarshal(raw, &list) == nil {
				for _, d := range list.Items {
					desired := 1
					if d.Spec.Replicas != nil {
						desired = *d.Spec.Replicas
					}
					out.Deployments = append(out.Deployments, DeployState{Name: d.Metadata.Name, Desired: desired, Ready: d.Status.ReadyReplicas})
				}
			}
		}
	}

	// 2. Poll true Redis Streams consumer-group lag + pending count (NOT monotonic XLEN!)
	redisCtx, redisCancel := context.WithTimeout(context.Background(), 1*time.Second)
	defer redisCancel()
	if groups, err := rdb.XInfoGroups(redisCtx, streamName).Result(); err == nil {
		for _, g := range groups {
			if g.Name == groupName {
				lag := g.Lag
				if lag < 0 {
					lag = 0
				}
				out.StreamLag = int(lag)
				out.StreamPending = int(g.Pending)
				out.QueueDepth = int(lag + g.Pending)
				break
			}
		}
	}

	// 3. Poll Prometheus metrics concurrently so an unreachable server never stalls >1.5s
	type promRes struct {
		key string
		val float64
	}
	queries := map[string]string{
		"wait":      `sum(vllm_num_requests_waiting)`,
		"run":       `sum(vllm_num_requests_running)`,
		"kv":        `avg(vllm_kv_cache_usage_perc)`,
		"ttft":      `avg(vllm_time_to_first_token_seconds_avg) * 1000`,
		"inflight":  `sum(chatbot_inflight_requests) or vector(0)`,
		"streams":   `sum(gateway_active_streams) or vector(0)`,
		"cpu":       `avg(chatbot_cpu_simulated_ratio) * 100`,
		"blocked":   `sum(rate(chatbot_guardrail_blocked_total[1m]))`,
		"ratelimit": `sum(rate(chatbot_ratelimited_total[1m]))`,
		"hits":      `sum(rate(chatbot_semantic_cache_hits_total[1m]))`,
		"total":     `sum(rate(chatbot_requests_total[1m]))`,
		"workers":   `sum(rag_worker_active_jobs) or vector(0)`,
	}

	resCh := make(chan promRes, len(queries))
	var wg sync.WaitGroup
	for k, expr := range queries {
		wg.Add(1)
		go func(key, q string) {
			defer wg.Done()
			resCh <- promRes{key: key, val: queryProm(hc, promURL, q)}
		}(k, expr)
	}
	wg.Wait()
	close(resCh)

	vals := make(map[string]float64, len(queries))
	for r := range resCh {
		vals[r.key] = safeFloat(r.val)
	}

	out.VllmWaiting = vals["wait"]
	out.VllmRunning = vals["run"]
	out.VllmKVCache = vals["kv"]
	out.VllmTTFTMs = vals["ttft"]
	out.InflightUsers = vals["inflight"] + vals["streams"]
	out.APIInflight = vals["inflight"]
	out.GatewayStreams = vals["streams"]
	out.WorkerActive = vals["workers"]
	out.AvgPodCPUPerc = vals["cpu"]
	out.BlockedCount = vals["blocked"]
	out.RateLimitCount = vals["ratelimit"]
	if vals["total"] > 0 {
		out.CacheHitRate = safeFloat(vals["hits"] / vals["total"])
	}

	return out
}

func queryProm(hc *http.Client, baseURL, expr string) float64 {
	u := fmt.Sprintf("%s/api/v1/query?query=%s", strings.TrimRight(baseURL, "/"), url.QueryEscape(expr))
	resp, err := hc.Get(u)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()

	var payload struct {
		Data struct {
			Result []struct {
				Value []any `json:"value"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return 0
	}
	if len(payload.Data.Result) == 0 || len(payload.Data.Result[0].Value) < 2 {
		return 0
	}
	if s, ok := payload.Data.Result[0].Value[1].(string); ok {
		if v, err := strconv.ParseFloat(s, 64); err == nil {
			return safeFloat(v)
		}
	}
	return 0
}
