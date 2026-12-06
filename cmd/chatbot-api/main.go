package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/vokythoai/chatbot-scale-lab/internal/guardrails"
	"github.com/vokythoai/chatbot-scale-lab/internal/memory"
	"github.com/vokythoai/chatbot-scale-lab/internal/prom"
	"github.com/vokythoai/chatbot-scale-lab/internal/servicekit"
)

type apiRequest struct {
	SessionID      string `json:"session_id,omitempty"`
	UserID         string `json:"user_id"`
	Prompt         string `json:"prompt"`
	IdempotencyKey string `json:"idempotency_key,omitempty"`
	MaxTokens      int    `json:"max_tokens,omitempty"`
}

type apiResponse struct {
	Pod              string  `json:"pod"`
	Reply            string  `json:"reply"`
	CacheHit         bool    `json:"cache_hit"`
	PIIRedacted      bool    `json:"pii_redacted"`
	FallbackUsed     bool    `json:"fallback_used"`
	PersonaVersion   int     `json:"persona_version,omitempty"`
	MemoriesRecalled int     `json:"memories_recalled,omitempty"`
	LatencyMs        float64 `json:"latency_ms"`
}

type chatServer struct {
	podName          string
	llmURL           string
	authSecret       string
	maxInflight      int
	enableGuardrails bool
	enableMemory     bool
	ready            *atomic.Bool
	sem              chan struct{}
	limiter          *guardrails.TokenBucketLimiter
	cache            *guardrails.SemanticCache
	idem             *guardrails.IdempotencyGuard
	mem              *memory.Manager
	httpClient       *http.Client

	reg             *prom.Registry
	gInflight       *prom.Gauge
	gLatency        *prom.Gauge
	gCPU            *prom.Gauge
	cTotal          *prom.Counter
	cCacheHit       *prom.Counter
	cBlocked        *prom.Counter
	cPIIRedact      *prom.Counter
	cRateLimit      *prom.Counter
	cFallback       *prom.Counter
	cTimeout        *prom.Counter
	cMemRecalls     *prom.Counter
	cS3Archives     *prom.Counter
	cMemErrors      *prom.Counter
	cPersonaUpdates *prom.Counter
}

func newChatServer() *chatServer {
	podName := servicekit.EnvStr("HOSTNAME", "chatbot-api-local")
	llmURL := servicekit.EnvStr("LLM_ENDPOINT", "http://mock-vllm:8000/v1/chat/completions")
	redisAddr := servicekit.EnvStr("REDIS_ADDR", "")
	awsEndpoint := servicekit.EnvStr("AWS_ENDPOINT_URL", "")
	awsRegion := servicekit.EnvStr("AWS_DEFAULT_REGION", "us-east-1")
	pgDSN := servicekit.EnvStr("POSTGRES_DSN", "")
	authSecret := servicekit.EnvStr("MEMORY_AUTH_SECRET", "")
	maxInflight := servicekit.EnvInt("MAX_INFLIGHT", 6)
	enableGuardrails := servicekit.EnvBool("ENABLE_GUARDRAILS", false)
	enableMemory := servicekit.EnvBool("ENABLE_MEMORY", false)
	tokenCapacity := float64(servicekit.EnvInt("TOKEN_BUCKET_CAPACITY", 200))
	tokenRefill := float64(servicekit.EnvInt("TOKEN_BUCKET_REFILL", 30))

	var rdb *redis.Client
	if redisAddr != "" {
		rdb = redis.NewClient(&redis.Options{Addr: redisAddr})
	}

	reg := prom.NewRegistry(map[string]string{"pod": podName, "service": "chatbot-api"})
	ready := &atomic.Bool{}
	ready.Store(true)

	s := &chatServer{
		podName:          podName,
		llmURL:           llmURL,
		authSecret:       authSecret,
		maxInflight:      maxInflight,
		enableGuardrails: enableGuardrails,
		enableMemory:     enableMemory,
		ready:            ready,
		sem:              make(chan struct{}, maxInflight),
		limiter:          guardrails.NewTokenBucketLimiter(tokenCapacity, tokenRefill).WithRedis(rdb),
		cache:            guardrails.NewSemanticCache(5 * time.Minute).WithRedis(rdb),
		idem:             guardrails.NewIdempotencyGuard(5 * time.Minute).WithRedis(rdb),
		httpClient:       &http.Client{Timeout: 20 * time.Second},
		reg:              reg,
		gInflight:        reg.RegisterGauge(prom.NewGauge("chatbot_inflight_requests", "Current in-flight HTTP chat requests")),
		gLatency:         reg.RegisterGauge(prom.NewGauge("chatbot_last_latency_ms", "Rolling latency in milliseconds")),
		gCPU:             reg.RegisterGauge(prom.NewGauge("chatbot_cpu_simulated_ratio", "Simulated CPU usage (I/O bound stays low ~10%)")),
		cTotal:           reg.RegisterCounter(prom.NewCounter("chatbot_requests_total", "Total chat API requests")),
		cCacheHit:        reg.RegisterCounter(prom.NewCounter("chatbot_semantic_cache_hits_total", "Total semantic cache hits")),
		cBlocked:         reg.RegisterCounter(prom.NewCounter("chatbot_guardrail_blocked_total", "Total prompt-injection blocks")),
		cPIIRedact:       reg.RegisterCounter(prom.NewCounter("chatbot_pii_redacted_total", "Total requests with PII redacted")),
		cRateLimit:       reg.RegisterCounter(prom.NewCounter("chatbot_ratelimited_total", "Total 429 token-rate-limited requests")),
		cFallback:        reg.RegisterCounter(prom.NewCounter("chatbot_fallback_total", "Total circuit-breaker fallback responses")),
		cTimeout:         reg.RegisterCounter(prom.NewCounter("chatbot_timeouts_total", "Total failed or timed-out upstream calls")),
		cMemRecalls:      reg.RegisterCounter(prom.NewCounter("chatbot_memory_recalls_total", "Total pgvector long-term memories recalled")),
		cS3Archives:      reg.RegisterCounter(prom.NewCounter("chatbot_s3_archives_total", "Total turns archived asynchronously to S3/Floci")),
		cMemErrors:       reg.RegisterCounter(prom.NewCounter("chatbot_memory_errors_total", "Total async memory/archive persistence errors")),
		cPersonaUpdates:  reg.RegisterCounter(prom.NewCounter("chatbot_persona_updates_total", "Total user persona updates persisted to DynamoDB/Floci")),
	}
	s.gCPU.Set(0.08)

	if enableMemory {
		if authSecret == "" {
			log.Printf("[chatbot-api] WARNING: ENABLE_MEMORY=true without MEMORY_AUTH_SECRET (single-tenant demo mode)")
		}
		s.mem = memory.NewManager(context.Background(), rdb, awsEndpoint, awsRegion, pgDSN,
			func() { s.cS3Archives.Inc() },
			func() { s.cMemErrors.Inc() },
		)
	}
	return s
}

func (s *chatServer) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", s.handleHealth)
	mux.HandleFunc("/metrics", s.handleMetrics)
	mux.HandleFunc("/persona", s.handlePersona)
	mux.HandleFunc("/chat", s.handleChat)
	return mux
}

func (s *chatServer) handleHealth(w http.ResponseWriter, _ *http.Request) {
	if !s.ready.Load() {
		http.Error(w, "draining", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok"))
}

func (s *chatServer) handleMetrics(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	s.reg.WriteText(w)
}

// resolveAuthenticatedUser enforces HMAC-signed identity when MEMORY_AUTH_SECRET is configured,
// preventing callers from reading or mutating another user's Persona or pgvector memories.
func (s *chatServer) resolveAuthenticatedUser(r *http.Request, requestedUserID string, requireAuth bool) (string, bool, int, string) {
	if s.authSecret == "" {
		return servicekit.ExtractIdentity(r, requestedUserID), true, 0, ""
	}
	verified, ok := servicekit.VerifySignedIdentity(r, s.authSecret)
	if !ok {
		if requireAuth || requestedUserID != "" || r.Header.Get("X-Authenticated-User") != "" {
			return "", false, http.StatusUnauthorized, `{"error":"valid X-Authenticated-User and X-Auth-Signature headers required"}`
		}
		// Unauthenticated anonymous request: isolated to client IP with memory disabled
		return servicekit.ExtractIdentity(r, ""), false, 0, ""
	}
	if requestedUserID != "" && requestedUserID != verified {
		return "", false, http.StatusForbidden, `{"error":"user_id does not match authenticated identity"}`
	}
	return verified, true, 0, ""
}

func sanitizePersonaField(s string, maxRunes int) (string, bool, string) {
	if bad, pat := guardrails.DetectPromptInjection(s); bad {
		return "", true, pat
	}
	clean, _ := guardrails.RedactPII(s)
	return memory.TruncateRunes(clean, maxRunes), false, ""
}

func (s *chatServer) handlePersona(w http.ResponseWriter, r *http.Request) {
	if !s.enableMemory || s.mem == nil {
		servicekit.WriteJSONError(w, http.StatusNotImplemented, `{"error":"memory/persona tier is disabled (enable ENABLE_MEMORY=true in Stage 05)"}`)
		return
	}
	switch r.Method {
	case http.MethodGet:
		userID, _, errCode, errMsg := s.resolveAuthenticatedUser(r, r.URL.Query().Get("user_id"), true)
		if errCode != 0 {
			servicekit.WriteJSONError(w, errCode, errMsg)
			return
		}
		p := s.mem.GetPersona(r.Context(), userID)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(p)

	case http.MethodPut, http.MethodPost:
		r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
		var p memory.UserPersona
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			servicekit.WriteJSONError(w, http.StatusBadRequest, `{"error":"invalid persona JSON"}`)
			return
		}
		userID, _, errCode, errMsg := s.resolveAuthenticatedUser(r, p.UserID, true)
		if errCode != 0 {
			servicekit.WriteJSONError(w, errCode, errMsg)
			return
		}
		p.UserID = userID
		p.Version = 0 // Server-owned monotonic version

		// Guardrail check on all user-editable persona fields (prevents system_prompt injection bypass!)
		for _, field := range []struct {
			ptr      *string
			maxRunes int
		}{
			{&p.Name, 80},
			{&p.Role, 80},
			{&p.Tone, 80},
			{&p.Language, 16},
			{&p.SystemPrompt, 500},
		} {
			clean, blocked, pat := sanitizePersonaField(*field.ptr, field.maxRunes)
			if blocked {
				s.cBlocked.Inc()
				servicekit.WriteJSONError(w, http.StatusBadRequest, fmt.Sprintf(`{"error":"persona blocked by guardrail","pattern":%q}`, pat))
				return
			}
			*field.ptr = clean
		}

		updated, err := s.mem.UpsertPersona(r.Context(), p)
		if err != nil {
			log.Printf("[chatbot-api] persona upsert failed for %s: %v", userID, err)
			servicekit.WriteJSONError(w, http.StatusBadGateway, `{"error":"failed to persist persona"}`)
			return
		}
		s.cPersonaUpdates.Inc()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(updated)

	default:
		servicekit.WriteJSONError(w, http.StatusMethodNotAllowed, `{"error":"GET or PUT required"}`)
	}
}

func (s *chatServer) handleChat(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		servicekit.WriteJSONError(w, http.StatusMethodNotAllowed, `{"error":"POST required"}`)
		return
	}
	start := time.Now()
	s.cTotal.Inc()

	r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
	var req apiRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		servicekit.WriteJSONError(w, http.StatusBadRequest, `{"error":"invalid JSON payload"}`)
		return
	}
	if req.Prompt == "" {
		servicekit.WriteJSONError(w, http.StatusBadRequest, `{"error":"prompt is required"}`)
		return
	}
	if req.MaxTokens <= 0 {
		req.MaxTokens = 32
	}
	if req.MaxTokens > 128 {
		req.MaxTokens = 128
	}

	identity, memoryAllowed, errCode, errMsg := s.resolveAuthenticatedUser(r, req.UserID, false)
	if errCode != 0 {
		servicekit.WriteJSONError(w, errCode, errMsg)
		return
	}

	// Run cheap Edge Guardrails (Injection + PII) BEFORE touching DynamoDB/pgvector!
	piiRedacted := false
	if s.enableGuardrails {
		if bad, pat := guardrails.DetectPromptInjection(req.Prompt); bad {
			s.cBlocked.Inc()
			servicekit.WriteJSONError(w, http.StatusBadRequest, fmt.Sprintf(`{"error":"blocked by guardrail","pattern":%q}`, pat))
			return
		}
		req.Prompt, piiRedacted = guardrails.RedactPII(req.Prompt)
		if piiRedacted {
			s.cPIIRedact.Inc()
		}
	}

	var (
		persona    memory.UserPersona
		cacheScope = identity
		useMemory  = s.enableMemory && s.mem != nil && memoryAllowed
	)
	if useMemory {
		persona = s.mem.GetPersona(r.Context(), identity)
		cacheScope = memory.CacheScope(identity, persona)
	}

	claimedIdem := false
	if s.enableGuardrails {
		if cached, ok := s.cache.Get(cacheScope, req.Prompt); ok {
			s.cCacheHit.Inc()
			s.writeSuccess(w, apiResponse{
				Pod:            s.podName,
				Reply:          cached,
				CacheHit:       true,
				PIIRedacted:    piiRedacted,
				PersonaVersion: persona.Version,
				LatencyMs:      float64(time.Since(start).Milliseconds()),
			})
			return
		}
		if !s.limiter.Allow(identity, float64(req.MaxTokens)) {
			s.cRateLimit.Inc()
			servicekit.WriteJSONError(w, http.StatusTooManyRequests, `{"error":"token rate limit exceeded"}`)
			return
		}
		if req.IdempotencyKey != "" {
			if !s.idem.Claim(identity + ":" + req.IdempotencyKey) {
				servicekit.WriteJSONError(w, http.StatusConflict, `{"error":"duplicate idempotency_key"}`)
				return
			}
			claimedIdem = true
		}
	}

	releaseIdem := func() {
		if claimedIdem {
			s.idem.Release(identity + ":" + req.IdempotencyKey)
		}
	}

	// Recall per-user long-term memories AFTER rate-limiting and guardrails
	llmPrompt := req.Prompt
	recalledCount := 0
	if useMemory {
		facts := s.mem.RecallMemories(r.Context(), identity, req.Prompt, 3)
		recalledCount = len(facts)
		if recalledCount > 0 {
			s.cMemRecalls.Add(uint64(recalledCount))
		}
		llmPrompt = memory.BuildPersonalizedPrompt(persona, facts, req.Prompt)
	}

	s.gInflight.Add(1)
	defer s.gInflight.Add(-1)

	select {
	case s.sem <- struct{}{}:
		defer func() { <-s.sem }()
	case <-time.After(8 * time.Second):
		releaseIdem()
		s.cTimeout.Inc()
		servicekit.WriteJSONError(w, http.StatusGatewayTimeout, `{"error":"pod worker pool saturated (timeout)"}`)
		return
	case <-r.Context().Done():
		releaseIdem()
		return
	}

	s.gCPU.Set(0.11 + (s.gInflight.Value()/float64(s.maxInflight))*0.04)

	reply, fallbackUsed, ok := s.callUpstreamLLM(r, identity, llmPrompt, req.MaxTokens)
	if !ok {
		releaseIdem()
		s.cTimeout.Inc()
		servicekit.WriteJSONError(w, http.StatusBadGateway, `{"error":"upstream llm unavailable"}`)
		return
	}
	if fallbackUsed {
		releaseIdem()
	} else {
		if s.enableGuardrails && reply != "" {
			s.cache.Set(cacheScope, req.Prompt, reply)
		}
		if useMemory {
			sess := req.SessionID
			if sess == "" {
				sess = "default"
			}
			s.mem.EnqueuePostTurn(memory.TurnArchive{
				Timestamp:  time.Now().UTC(),
				UserID:     identity,
				SessionID:  sess,
				PersonaVer: persona.Version,
				Prompt:     req.Prompt,
				Reply:      reply,
			})
		}
	}

	latMs := float64(time.Since(start).Milliseconds())
	s.gLatency.Set(latMs)
	s.writeSuccess(w, apiResponse{
		Pod:              s.podName,
		Reply:            reply,
		PIIRedacted:      piiRedacted,
		FallbackUsed:     fallbackUsed,
		PersonaVersion:   persona.Version,
		MemoriesRecalled: recalledCount,
		LatencyMs:        latMs,
	})
}

func (s *chatServer) callUpstreamLLM(r *http.Request, identity, prompt string, maxTokens int) (string, bool, bool) {
	payload, _ := json.Marshal(map[string]any{
		"prompt":     prompt,
		"max_tokens": maxTokens,
		"stream":     false,
		"user_id":    identity,
	})
	upReq, err := http.NewRequestWithContext(r.Context(), http.MethodPost, s.llmURL, bytes.NewReader(payload))
	if err != nil {
		return "", false, false
	}
	upReq.Header.Set("Content-Type", "application/json")

	upResp, err := s.httpClient.Do(upReq)
	if err != nil || upResp.StatusCode >= 400 {
		if upResp != nil {
			_ = upResp.Body.Close()
		}
		if s.enableGuardrails {
			s.cFallback.Inc()
			return "[Fallback Model] Primary LLM temporarily saturated; served degraded response safely.", true, true
		}
		return "", false, false
	}
	defer upResp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(upResp.Body, 1<<20))
	var parsed struct {
		Reply string `json:"reply"`
	}
	if err := json.Unmarshal(body, &parsed); err == nil && parsed.Reply != "" {
		return parsed.Reply, false, true
	}
	return string(body), false, true
}

func (s *chatServer) writeSuccess(w http.ResponseWriter, resp apiResponse) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func main() {
	port := servicekit.EnvStr("PORT", "8080")
	app := newChatServer()
	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           app.routes(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Printf("[chatbot-api] pod=%s listening on :%s (llm=%s, maxInflight=%d, guardrails=%v, memory=%v, auth=%v)",
		app.podName, port, app.llmURL, app.maxInflight, app.enableGuardrails, app.enableMemory, app.authSecret != "")
	servicekit.ServeWithGracefulShutdown(srv, app.ready, "chatbot-api", 25*time.Second, func() {
		if app.mem != nil {
			app.mem.Close()
		}
	})
}
