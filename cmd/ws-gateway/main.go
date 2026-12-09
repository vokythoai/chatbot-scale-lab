package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/vokythoai/chatbot-scale-lab/internal/guardrails"
	"github.com/vokythoai/chatbot-scale-lab/internal/prom"
	"github.com/vokythoai/chatbot-scale-lab/internal/servicekit"
)

type streamChatRequest struct {
	SessionID      string `json:"session_id"`
	UserID         string `json:"user_id"`
	Prompt         string `json:"prompt"`
	IdempotencyKey string `json:"idempotency_key,omitempty"`
	MaxTokens      int    `json:"max_tokens,omitempty"`
}

func randomID(prefix string) string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return prefix + "-" + hex.EncodeToString(b[:])
}

// pubsubBroker multiplexes a single Redis PSUBSCRIBE connection across all concurrent SSE sessions in this pod.
type pubsubBroker struct {
	mu   sync.RWMutex
	subs map[string]chan string
}

func newPubsubBroker(ctx context.Context, rdb *redis.Client) *pubsubBroker {
	b := &pubsubBroker{subs: make(map[string]chan string)}
	go func() {
		for ctx.Err() == nil {
			ps := rdb.PSubscribe(ctx, "chat:resp:*")
			for msg := range ps.Channel() {
				b.dispatch(msg.Channel, msg.Payload)
			}
			_ = ps.Close()
			if ctx.Err() == nil {
				time.Sleep(500 * time.Millisecond)
			}
		}
	}()
	return b
}

func (b *pubsubBroker) dispatch(channel, payload string) {
	b.mu.RLock()
	out, ok := b.subs[channel]
	b.mu.RUnlock()
	if !ok {
		return
	}
	if payload == "[DONE]" {
		select {
		case out <- payload:
		case <-time.After(2 * time.Second):
		}
		return
	}
	select {
	case out <- payload:
	default:
	}
}

func (b *pubsubBroker) Subscribe(channel string) (chan string, func()) {
	ch := make(chan string, 128)
	b.mu.Lock()
	b.subs[channel] = ch
	b.mu.Unlock()
	return ch, func() {
		b.mu.Lock()
		delete(b.subs, channel)
		b.mu.Unlock()
	}
}

type gatewayServer struct {
	podName          string
	streamName       string
	groupName        string
	enableGuardrails bool
	rdb              *redis.Client
	broker           *pubsubBroker
	limiter          *guardrails.TokenBucketLimiter
	cache            *guardrails.SemanticCache
	ready            *atomic.Bool

	reg             *prom.Registry
	gActiveSessions *prom.Gauge
	cEnqueued       *prom.Counter
	cCacheHits      *prom.Counter
	cBlocked        *prom.Counter
	cRateLimited    *prom.Counter
}

func (g *gatewayServer) ensureStreamGroup(ctx context.Context) {
	go func() {
		for ctx.Err() == nil {
			err := g.rdb.XGroupCreateMkStream(ctx, g.streamName, g.groupName, "$").Err()
			if err == nil || strings.Contains(err.Error(), "BUSYGROUP") {
				log.Printf("[ws-gateway] ensured Redis stream=%s group=%s", g.streamName, g.groupName)
				return
			}
			time.Sleep(1 * time.Second)
		}
	}()
}

func (g *gatewayServer) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if !g.ready.Load() {
			http.Error(w, "draining", http.StatusServiceUnavailable)
			return
		}
		if err := g.rdb.Ping(r.Context()).Err(); err != nil {
			http.Error(w, "redis unreachable", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/metrics", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		g.reg.WriteText(w)
	})
	mux.HandleFunc("/chat", g.handleChat)
	return mux
}

func (g *gatewayServer) handleChat(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		servicekit.WriteJSONError(w, http.StatusMethodNotAllowed, `{"error":"POST required"}`)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
	var req streamChatRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		servicekit.WriteJSONError(w, http.StatusBadRequest, `{"error":"invalid JSON payload"}`)
		return
	}
	if req.Prompt == "" {
		servicekit.WriteJSONError(w, http.StatusBadRequest, `{"error":"prompt is required"}`)
		return
	}
	identity := servicekit.ExtractIdentity(r, req.UserID)
	if req.SessionID == "" {
		req.SessionID = randomID("sess")
	}
	if req.MaxTokens <= 0 {
		req.MaxTokens = 32
	}
	if req.MaxTokens > 128 {
		req.MaxTokens = 128
	}

	if g.enableGuardrails {
		if bad, pat := guardrails.DetectPromptInjection(req.Prompt); bad {
			g.cBlocked.Inc()
			servicekit.WriteJSONError(w, http.StatusBadRequest, fmt.Sprintf(`{"error":"blocked","pattern":%q}`, pat))
			return
		}
		req.Prompt, _ = guardrails.RedactPII(req.Prompt)
		if ans, ok := g.cache.Get(identity, req.Prompt); ok {
			g.cCacheHits.Inc()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"gateway":   g.podName,
				"cache_hit": true,
				"reply":     ans,
			})
			return
		}
		if !g.limiter.Allow(identity, float64(req.MaxTokens)) {
			g.cRateLimited.Inc()
			servicekit.WriteJSONError(w, http.StatusTooManyRequests, `{"error":"token rate limit exceeded"}`)
			return
		}
	}

	g.gActiveSessions.Add(1)
	defer g.gActiveSessions.Add(-1)

	jobID := randomID("job")
	if req.IdempotencyKey == "" {
		req.IdempotencyKey = jobID
	}
	respChan := "chat:resp:" + jobID

	sessKey := "chat:session:" + req.SessionID
	_ = g.rdb.RPush(r.Context(), sessKey, "user:"+req.Prompt).Err()
	_ = g.rdb.LTrim(r.Context(), sessKey, -20, -1).Err()
	_ = g.rdb.Expire(r.Context(), sessKey, 30*time.Minute).Err()

	ch, unsub := g.broker.Subscribe(respChan)
	defer unsub()

	// Timing budget: worker checks XPendingExt + lock existence before calling XClaim, so active slow jobs
	// never have their idle clock reset. On worker crash, the 12s heartbeated lock expires before/within the
	// 15s MinIdle window, giving max(12s, 15s) + 5s tick = 20s worst-case crash recovery (< 25s mid-stream & 45s first-chunk).
	if err := g.rdb.XAdd(r.Context(), &redis.XAddArgs{
		Stream: g.streamName,
		MaxLen: 2000,
		Approx: true,
		Values: map[string]any{
			"job_id":           jobID,
			"session_id":       req.SessionID,
			"user_id":          identity,
			"prompt":           req.Prompt,
			"idempotency_key":  identity + ":" + req.IdempotencyKey,
			"max_tokens":       req.MaxTokens,
			"deadline_unix_ms": time.Now().Add(65 * time.Second).UnixMilli(),
		},
	}).Err(); err != nil {
		servicekit.WriteJSONError(w, http.StatusServiceUnavailable, `{"error":"failed to enqueue chat job"}`)
		return
	}
	g.cEnqueued.Inc()

	g.streamResponse(w, r, ch, identity, req.Prompt)
}

func (g *gatewayServer) streamResponse(w http.ResponseWriter, r *http.Request, ch <-chan string, identity, prompt string) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, _ := w.(http.Flusher)

	idleTimeout := time.NewTimer(45 * time.Second)
	defer idleTimeout.Stop()

	var textBuf strings.Builder
	hadError := false
	for {
		select {
		case <-r.Context().Done():
			return
		case <-idleTimeout.C:
			fmt.Fprintf(w, "data: {\"error\":\"worker stream timeout\"}\n\n")
			if flusher != nil {
				flusher.Flush()
			}
			return
		case payload, ok := <-ch:
			if !ok {
				return
			}
			if !idleTimeout.Stop() {
				select {
				case <-idleTimeout.C:
				default:
				}
			}
			idleTimeout.Reset(25 * time.Second)

			if payload == "[DONE]" {
				if g.enableGuardrails && !hadError && textBuf.Len() > 0 {
					g.cache.Set(identity, prompt, strings.TrimSpace(textBuf.String()))
				}
				fmt.Fprintf(w, "data: [DONE]\n\n")
				if flusher != nil {
					flusher.Flush()
				}
				return
			}
			var chunk struct {
				Delta string `json:"delta"`
				Error string `json:"error"`
				Reset bool   `json:"reset"`
			}
			if json.Unmarshal([]byte(payload), &chunk) == nil {
				switch {
				case chunk.Reset:
					// The job moved to another worker after a crash; it restarts the answer from
					// the first token. Clients drop what they have rendered so far.
					textBuf.Reset()
				case chunk.Error != "":
					hadError = true
				case chunk.Delta != "":
					textBuf.WriteString(chunk.Delta)
				}
			}
			fmt.Fprintf(w, "data: %s\n\n", payload)
			if flusher != nil {
				flusher.Flush()
			}
		}
	}
}

func main() {
	port := servicekit.EnvStr("PORT", "8080")
	podName := servicekit.EnvStr("HOSTNAME", "ws-gateway-local")
	redisAddr := servicekit.EnvStr("REDIS_ADDR", "redis:6379")
	streamName := servicekit.EnvStr("REDIS_STREAM", "chat:jobs")
	groupName := servicekit.EnvStr("REDIS_GROUP", "rag-workers")
	enableGuardrails := servicekit.EnvBool("ENABLE_GUARDRAILS", false)

	rdb := redis.NewClient(&redis.Options{Addr: redisAddr})
	bgCtx, bgCancel := context.WithCancel(context.Background())

	reg := prom.NewRegistry(map[string]string{"pod": podName, "service": "ws-gateway"})
	ready := &atomic.Bool{}
	ready.Store(true)

	gw := &gatewayServer{
		podName:          podName,
		streamName:       streamName,
		groupName:        groupName,
		enableGuardrails: enableGuardrails,
		rdb:              rdb,
		broker:           newPubsubBroker(bgCtx, rdb),
		limiter:          guardrails.NewTokenBucketLimiter(240, 35).WithRedis(rdb),
		cache:            guardrails.NewSemanticCache(5 * time.Minute).WithRedis(rdb),
		ready:            ready,
		reg:              reg,
		gActiveSessions:  reg.RegisterGauge(prom.NewGauge("gateway_active_streams", "Active SSE/WebSocket streaming sessions")),
		cEnqueued:        reg.RegisterCounter(prom.NewCounter("gateway_jobs_enqueued_total", "Total chat jobs pushed to Redis Streams")),
		cCacheHits:       reg.RegisterCounter(prom.NewCounter("gateway_semantic_cache_hits_total", "Edge semantic cache hits")),
		cBlocked:         reg.RegisterCounter(prom.NewCounter("gateway_guardrail_blocked_total", "Blocked prompts at edge")),
		cRateLimited:     reg.RegisterCounter(prom.NewCounter("gateway_ratelimited_total", "Token rate-limited requests at edge")),
	}
	gw.ensureStreamGroup(bgCtx)

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           gw.routes(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Printf("[ws-gateway] pod=%s listening on :%s (redis=%s, stream=%s, guardrails=%v)",
		podName, port, redisAddr, streamName, enableGuardrails)
	servicekit.ServeWithGracefulShutdown(srv, ready, "ws-gateway", 35*time.Second, bgCancel)
}
