package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/vokythoai/chatbot-scale-lab/internal/prom"
	"github.com/vokythoai/chatbot-scale-lab/internal/servicekit"
)

var (
	renewLockScript = redis.NewScript(`
if redis.call("GET", KEYS[1]) == ARGV[1] then
	return redis.call("EXPIRE", KEYS[1], tonumber(ARGV[2]))
end
return 0
`)
	releaseLockScript = redis.NewScript(`
if redis.call("GET", KEYS[1]) == ARGV[1] then
	return redis.call("DEL", KEYS[1])
end
return 0
`)
)

func main() {
	podName := servicekit.EnvStr("HOSTNAME", "rag-worker-local")
	redisAddr := servicekit.EnvStr("REDIS_ADDR", "redis:6379")
	streamName := servicekit.EnvStr("REDIS_STREAM", "chat:jobs")
	groupName := servicekit.EnvStr("REDIS_GROUP", "rag-workers")
	llmURL := servicekit.EnvStr("LLM_ENDPOINT", "http://mock-vllm:8000/v1/chat/completions")
	ragDelayMs := servicekit.EnvInt("RAG_LOOKUP_MS", 180)
	concurrency := max(servicekit.EnvInt("WORKER_CONCURRENCY", 4), 1)
	metricsPort := servicekit.EnvStr("METRICS_PORT", "9091")

	rdb := redis.NewClient(&redis.Options{Addr: redisAddr})
	httpClient := &http.Client{Timeout: 30 * time.Second}

	reg := prom.NewRegistry(map[string]string{"pod": podName, "service": "rag-worker"})
	gActiveJobs := reg.RegisterGauge(prom.NewGauge("rag_worker_active_jobs", "Currently executing RAG/Agent jobs"))
	cProcessed := reg.RegisterCounter(prom.NewCounter("rag_worker_processed_total", "Total completed jobs"))
	cFailed := reg.RegisterCounter(prom.NewCounter("rag_worker_failed_total", "Total failed job attempts, each retried by claimOrphans"))
	cGaveUp := reg.RegisterCounter(prom.NewCounter("rag_worker_gave_up_total", "Jobs answered with an error after maxDeliveries attempts or past their deadline"))
	cExpired := reg.RegisterCounter(prom.NewCounter("rag_worker_expired_total", "Abandoned jobs skipped past deadline"))
	cDeduped := reg.RegisterCounter(prom.NewCounter("rag_worker_idempotency_skips_total", "Duplicate jobs skipped via idempotency key"))

	var ready atomic.Bool
	ready.Store(true)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// Metrics & real readiness/liveness HTTP server
	metricsSrv := &http.Server{
		Addr:              ":" + metricsPort,
		ReadHeaderTimeout: 5 * time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/livez" {
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte("ok"))
				return
			}
			if r.URL.Path == "/healthz" {
				if !ready.Load() || ctx.Err() != nil {
					http.Error(w, "draining", http.StatusServiceUnavailable)
					return
				}
				if err := rdb.Ping(r.Context()).Err(); err != nil {
					http.Error(w, "redis unreachable", http.StatusServiceUnavailable)
					return
				}
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte("ok"))
				return
			}
			if r.URL.Path == "/metrics" {
				w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
				reg.WriteText(w)
				return
			}
			http.NotFound(w, r)
		}),
	}
	go func() {
		if err := metricsSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("[rag-worker] metrics server failed: %v", err)
		}
	}()

	// Ensure stream & consumer group exist
	for ctx.Err() == nil {
		err := rdb.XGroupCreateMkStream(ctx, streamName, groupName, "$").Err()
		if err == nil || strings.Contains(err.Error(), "BUSYGROUP") {
			break
		}
		log.Printf("[rag-worker] waiting for redis %s: %v", redisAddr, err)
		time.Sleep(2 * time.Second)
	}

	// Job slots: a worker spends almost all of a job waiting on the RAG lookup and the LLM
	// stream, so one pod runs up to `concurrency` jobs at once. A slot is taken BEFORE a job is
	// read or claimed, so the pod never pulls more work into its PEL than it can start now.
	slots := make(chan struct{}, concurrency)
	var jobsWG sync.WaitGroup
	acquireFree := func(limit int) int {
		n := 0
		for n < limit {
			select {
			case slots <- struct{}{}:
				n++
			default:
				return n
			}
		}
		return n
	}
	release := func(n int) {
		for range n {
			<-slots
		}
	}
	dispatch := func(msg redis.XMessage, deliveries int64) {
		jobsWG.Add(1)
		go func() {
			defer jobsWG.Done()
			defer release(1)
			processJob(context.Background(), rdb, httpClient, llmURL, streamName, groupName, podName, ragDelayMs, msg, deliveries, gActiveJobs, cProcessed, cFailed, cGaveUp, cExpired, cDeduped)
		}()
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)
	go func() {
		<-sigCh
		ready.Store(false)
		log.Printf("[rag-worker] SIGTERM received, finishing active jobs before shutdown...")
		cancel()
	}()

	log.Printf("[rag-worker] pod=%s consuming stream=%s group=%s llm=%s concurrency=%d", podName, streamName, groupName, llmURL, concurrency)

	nextRecovery := time.Now()
	for ctx.Err() == nil {
		// Block until at least one slot is free, then fill every free slot: orphaned jobs first
		// (checked every 5s), then new jobs from the stream.
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			continue
		}
		free := 1 + acquireFree(concurrency-1)
		if time.Now().After(nextRecovery) {
			nextRecovery = time.Now().Add(5 * time.Second)
			for _, job := range claimOrphans(ctx, rdb, streamName, groupName, podName, min(free, 5)) {
				dispatch(job.msg, job.deliveries)
				free--
			}
			if free == 0 {
				continue
			}
		}
		streams, err := rdb.XReadGroup(ctx, &redis.XReadGroupArgs{
			Group:    groupName,
			Consumer: podName,
			Streams:  []string{streamName, ">"},
			Count:    int64(free),
			Block:    2 * time.Second,
		}).Result()
		if err != nil {
			release(free)
			if errors.Is(err, redis.Nil) || ctx.Err() != nil {
				continue
			}
			// Auto-heal consumer group if Redis restarted without persistence
			if strings.Contains(err.Error(), "NOGROUP") {
				_ = rdb.XGroupCreateMkStream(ctx, streamName, groupName, "0").Err()
			}
			log.Printf("[rag-worker] XReadGroup error: %v", err)
			time.Sleep(time.Second)
			continue
		}

		started := 0
		for _, s := range streams {
			for _, msg := range s.Messages {
				dispatch(msg, 1)
				started++
			}
		}
		release(free - started)
	}

	// Let every in-flight job finish. Remove the consumer registration ONLY if no pending entries
	// remain (so unacked failed jobs stay in the PEL for healthy workers to XClaim & retry).
	jobsWG.Wait()
	cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cleanCancel()
	if rem, err := rdb.XPendingExt(cleanCtx, &redis.XPendingExtArgs{
		Stream:   streamName,
		Group:    groupName,
		Consumer: podName,
		Start:    "-",
		End:      "+",
		Count:    1,
	}).Result(); err == nil && len(rem) == 0 {
		_ = rdb.XGroupDelConsumer(cleanCtx, streamName, groupName, podName).Err()
	}
	_ = metricsSrv.Shutdown(cleanCtx)
	log.Printf("[rag-worker] pod=%s shut down cleanly", podName)
}

// claimedJob is an orphaned job taken over by this worker, with its delivery count including this attempt.
type claimedJob struct {
	msg        redis.XMessage
	deliveries int64
}

// claimOrphans recovers up to limit jobs left in the PEL by a crashed worker or a failed attempt.
// It inspects idle entries with XPendingExt first and skips jobs whose idempotency lock is still
// heartbeated WITHOUT calling XClaim, so a slow healthy job keeps its idle clock and its PEL owner.
func claimOrphans(ctx context.Context, rdb *redis.Client, streamName, groupName, podName string, limit int) []claimedJob {
	pending, err := rdb.XPendingExt(ctx, &redis.XPendingExtArgs{
		Stream: streamName,
		Group:  groupName,
		Idle:   15 * time.Second,
		Start:  "-",
		End:    "+",
		Count:  32,
	}).Result()
	if err != nil {
		if strings.Contains(err.Error(), "NOGROUP") {
			_ = rdb.XGroupCreateMkStream(ctx, streamName, groupName, "0").Err()
		}
		return nil
	}
	var claimIDs []string
	delivered := make(map[string]int64, limit)
	for _, p := range pending {
		if len(claimIDs) >= limit {
			break
		}
		entries, rerr := rdb.XRange(ctx, streamName, p.ID, p.ID).Result()
		if rerr != nil || len(entries) == 0 {
			continue
		}
		if idemKey, _ := entries[0].Values["idempotency_key"].(string); idemKey != "" {
			if exists, eerr := rdb.Exists(ctx, "idem:lock:"+idemKey).Result(); eerr == nil && exists > 0 {
				continue
			}
		}
		claimIDs = append(claimIDs, p.ID)
		delivered[p.ID] = p.RetryCount
	}
	if len(claimIDs) == 0 {
		return nil
	}
	msgs, err := rdb.XClaim(ctx, &redis.XClaimArgs{
		Stream:   streamName,
		Group:    groupName,
		Consumer: podName,
		MinIdle:  15 * time.Second,
		Messages: claimIDs,
	}).Result()
	if err != nil {
		return nil
	}
	jobs := make([]claimedJob, len(msgs))
	for i, m := range msgs {
		// XClaim counts as one more delivery.
		jobs[i] = claimedJob{msg: m, deliveries: delivered[m.ID] + 1}
	}
	return jobs
}

// maxDeliveries is how many attempts a job gets before the client is told it failed.
const maxDeliveries = 3

func processJob(
	ctx context.Context,
	rdb *redis.Client,
	httpClient *http.Client,
	llmURL, streamName, groupName, podName string,
	ragDelayMs int,
	msg redis.XMessage,
	deliveries int64,
	gActive *prom.Gauge,
	cProcessed, cFailed, cGaveUp, cExpired, cDeduped *prom.Counter,
) {
	gActive.Add(1)
	defer gActive.Add(-1)

	jobID, _ := msg.Values["job_id"].(string)
	prompt, _ := msg.Values["prompt"].(string)
	idemKey, _ := msg.Values["idempotency_key"].(string)
	respChan := "chat:resp:" + jobID
	var deadlineMs int64
	if dlRaw, ok := msg.Values["deadline_unix_ms"].(string); ok {
		deadlineMs, _ = strconv.ParseInt(dlRaw, 10, 64)
	}
	pastDeadline := func() bool { return deadlineMs > 0 && time.Now().UnixMilli() > deadlineMs }

	// A retried job may already have streamed part of its answer in an earlier attempt.
	// Tell the gateway to discard it before this attempt sends anything, so the client never
	// sees the start of the answer twice.
	announceRetry := func() {
		if deliveries > 1 {
			_ = rdb.Publish(ctx, respChan, fmt.Sprintf(`{"pod":%q,"reset":true}`, podName)).Err()
		}
	}

	// fail handles a retryable failure. The job normally stays in the PEL WITHOUT telling the
	// client anything: once its lock lapses, claimOrphans hands it to a worker that resets the
	// stream and answers from the first token. Only the last attempt, or one past the client's
	// deadline, ends the client stream with an error and acknowledges the job.
	fail := func(reason string) {
		cFailed.Inc()
		if deliveries < maxDeliveries && !pastDeadline() {
			log.Printf("[rag-worker] job=%s attempt %d failed (%s); left for retry", jobID, deliveries, reason)
			return
		}
		cGaveUp.Inc()
		log.Printf("[rag-worker] job=%s attempt %d failed (%s); giving up", jobID, deliveries, reason)
		_ = rdb.Publish(ctx, respChan, fmt.Sprintf(`{"error":%q,"attempts":%d}`, reason, deliveries)).Err()
		_ = rdb.Publish(ctx, respChan, "[DONE]").Err()
		_ = rdb.XAck(ctx, streamName, groupName, msg.ID).Err()
	}

	// Skip abandoned jobs whose client already timed out
	if pastDeadline() {
		cExpired.Inc()
		_ = rdb.XAck(ctx, streamName, groupName, msg.ID).Err()
		return
	}

	maxTokens := 32
	if mtRaw, ok := msg.Values["max_tokens"].(string); ok {
		if n, err := strconv.Atoi(mtRaw); err == nil && n > 0 && n <= 128 {
			maxTokens = n
		}
	}

	// Two-phase Idempotency with heartbeated ownership lock:
	// Lock TTL is 12s (< 15s XPendingExt/XClaim MinIdle) and renewed every 4s while alive.
	// - Slow healthy jobs stay locked so recovery workers skip them without touching PEL ownership.
	// - Crashed workers stop heartbeating, so lock expires before XClaim fires.
	lockKey := ""
	lockOwner := fmt.Sprintf("%s:%d", podName, time.Now().UnixNano())
	var stopHeartbeat context.CancelFunc
	if idemKey != "" {
		doneVal, err := rdb.Get(ctx, "idem:done:"+idemKey).Result()
		if err == nil && doneVal != "" {
			cDeduped.Inc()
			announceRetry()
			_ = rdb.Publish(ctx, respChan, fmt.Sprintf(`{"pod":%q,"delta":%q}`, podName, doneVal)).Err()
			_ = rdb.Publish(ctx, respChan, "[DONE]").Err()
			_ = rdb.XAck(ctx, streamName, groupName, msg.ID).Err()
			return
		}
		lockKey = "idem:lock:" + idemKey
		locked, err := rdb.SetNX(ctx, lockKey, lockOwner, 12*time.Second).Result()
		if err == nil && !locked {
			// Another active worker owns this key right now; leave pending without acknowledging
			return
		}
		hbCtx, cancel := context.WithCancel(ctx)
		stopHeartbeat = cancel
		go func() {
			tk := time.NewTicker(4 * time.Second)
			defer tk.Stop()
			for {
				select {
				case <-hbCtx.Done():
					return
				case <-tk.C:
					_ = renewLockScript.Run(hbCtx, rdb, []string{lockKey}, lockOwner, 12).Err()
				}
			}
		}()
	}

	releaseLock := func() {
		if stopHeartbeat != nil {
			stopHeartbeat()
		}
		if lockKey != "" {
			_ = releaseLockScript.Run(ctx, rdb, []string{lockKey}, lockOwner).Err()
		}
	}
	defer releaseLock()

	announceRetry()

	// Simulate Vector DB (RAG) retrieval latency
	time.Sleep(time.Duration(ragDelayMs) * time.Millisecond)

	body, _ := json.Marshal(map[string]any{
		"prompt":     fmt.Sprintf("[RAG Context] %s", prompt),
		"max_tokens": maxTokens,
		"stream":     true,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, llmURL, bytes.NewReader(body))
	if err != nil {
		fail("bad llm request")
		return
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := httpClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			_ = resp.Body.Close()
		}
		fail("llm call failed")
		return
	}
	defer resp.Body.Close()

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 512*1024)
	var collected strings.Builder
	sawDone := false
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		data := strings.TrimPrefix(line, "data: ")
		if data == "[DONE]" {
			sawDone = true
			break
		}
		var chunk struct {
			Delta string `json:"delta"`
		}
		if json.Unmarshal([]byte(data), &chunk) == nil && chunk.Delta != "" {
			collected.WriteString(chunk.Delta)
		}
		_ = rdb.Publish(ctx, respChan, data).Err()
	}
	if scanner.Err() != nil || !sawDone {
		fail("truncated llm stream")
		return
	}

	// Commit idempotency completion & XAck ONLY after full stream succeeded (defer releaseLock frees lock)
	if idemKey != "" {
		_ = rdb.Set(ctx, "idem:done:"+idemKey, strings.TrimSpace(collected.String()), 5*time.Minute).Err()
	}
	_ = rdb.Publish(ctx, respChan, "[DONE]").Err()
	_ = rdb.XAck(ctx, streamName, groupName, msg.ID).Err()
	cProcessed.Inc()
}
