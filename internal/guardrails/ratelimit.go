package guardrails

import (
	"context"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

// TokenBucketLimiter limits token consumption per identity with bounded memory eviction
// and optional Redis-backed distributed enforcement across replicas.
type TokenBucketLimiter struct {
	mu         sync.Mutex
	capacity   float64
	refillPerS float64
	maxEntries int
	idleTTL    time.Duration
	buckets    map[string]*bucketState
	rdb        *redis.Client
}

type bucketState struct {
	tokens     float64
	lastRefill time.Time
}

var redisTokenBucketScript = redis.NewScript(`
local key = KEYS[1]
local cap = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local ttl_sec = tonumber(ARGV[5])

local data = redis.call("HMGET", key, "tokens", "ts")
local tokens = tonumber(data[1])
local ts = tonumber(data[2])
if tokens == nil or ts == nil then
  tokens = cap
  ts = now_ms
end

local elapsed = math.max(0, (now_ms - ts) / 1000.0)
tokens = math.min(cap, tokens + elapsed * rate)
if tokens < cost then
  redis.call("HSET", key, "tokens", tokens, "ts", now_ms)
  redis.call("EXPIRE", key, ttl_sec)
  return 0
end
tokens = tokens - cost
redis.call("HSET", key, "tokens", tokens, "ts", now_ms)
redis.call("EXPIRE", key, ttl_sec)
return 1
`)

func NewTokenBucketLimiter(capacity, refillPerSecond float64) *TokenBucketLimiter {
	return &TokenBucketLimiter{
		capacity:   capacity,
		refillPerS: refillPerSecond,
		maxEntries: 2048,
		idleTTL:    10 * time.Minute,
		buckets:    make(map[string]*bucketState),
	}
}

// WithRedis enables shared cross-pod token-bucket accounting via an atomic Redis Lua script.
func (l *TokenBucketLimiter) WithRedis(rdb *redis.Client) *TokenBucketLimiter {
	l.rdb = rdb
	return l
}

func (l *TokenBucketLimiter) Allow(userID string, cost float64) bool {
	if cost <= 0 {
		cost = 1
	}
	if cost > l.capacity {
		cost = l.capacity
	}

	if l.rdb != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		defer cancel()
		res, err := redisTokenBucketScript.Run(ctx, l.rdb, []string{"rl:tok:" + userID},
			l.capacity, l.refillPerS, time.Now().UnixMilli(), cost, 600).Int()
		if err == nil {
			return res == 1
		}
	}

	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()

	if len(l.buckets) >= l.maxEntries {
		l.evictLocked(now)
	}

	b, ok := l.buckets[userID]
	if !ok {
		b = &bucketState{tokens: l.capacity, lastRefill: now}
		l.buckets[userID] = b
	}
	elapsed := now.Sub(b.lastRefill).Seconds()
	b.tokens += elapsed * l.refillPerS
	if b.tokens > l.capacity {
		b.tokens = l.capacity
	}
	b.lastRefill = now

	if b.tokens < cost {
		return false
	}
	b.tokens -= cost
	return true
}

func (l *TokenBucketLimiter) evictLocked(now time.Time) {
	for k, v := range l.buckets {
		if now.Sub(v.lastRefill) > l.idleTTL {
			delete(l.buckets, k)
		}
	}
	for len(l.buckets) >= l.maxEntries {
		var oldestK string
		var oldestT time.Time
		first := true
		for k, v := range l.buckets {
			if first || v.lastRefill.Before(oldestT) {
				oldestK = k
				oldestT = v.lastRefill
				first = false
			}
		}
		if oldestK == "" {
			break
		}
		delete(l.buckets, oldestK)
	}
}
