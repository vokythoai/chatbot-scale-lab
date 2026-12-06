package guardrails

import (
	"context"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

// IdempotencyGuard prevents duplicate tool side-effects across retries while allowing failed attempts to retry.
type IdempotencyGuard struct {
	mu         sync.Mutex
	ttl        time.Duration
	maxEntries int
	seen       map[string]time.Time
	rdb        *redis.Client
}

func NewIdempotencyGuard(ttl time.Duration) *IdempotencyGuard {
	return &IdempotencyGuard{
		ttl:        ttl,
		maxEntries: 4096,
		seen:       make(map[string]time.Time),
	}
}

func (g *IdempotencyGuard) WithRedis(rdb *redis.Client) *IdempotencyGuard {
	g.rdb = rdb
	return g
}

// Claim acquires an idempotency slot. Call Release(key) if the operation fails so safe retries are allowed.
func (g *IdempotencyGuard) Claim(key string) bool {
	if key == "" {
		return true
	}
	if g.rdb != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
		defer cancel()
		ok, err := g.rdb.SetNX(ctx, "idem:"+key, "1", g.ttl).Result()
		if err == nil {
			return ok
		}
	}

	now := time.Now()
	g.mu.Lock()
	defer g.mu.Unlock()

	if exp, ok := g.seen[key]; ok && now.Before(exp) {
		return false
	}
	if len(g.seen) >= g.maxEntries {
		for k, exp := range g.seen {
			if now.After(exp) {
				delete(g.seen, k)
			}
		}
		for len(g.seen) >= g.maxEntries {
			for k := range g.seen {
				delete(g.seen, k)
				break
			}
		}
	}
	g.seen[key] = now.Add(g.ttl)
	return true
}

// Release frees an idempotency key when an upstream operation fails so the caller can safely retry.
func (g *IdempotencyGuard) Release(key string) {
	if key == "" {
		return
	}
	if g.rdb != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
		defer cancel()
		_ = g.rdb.Del(ctx, "idem:"+key).Err()
	}
	g.mu.Lock()
	delete(g.seen, key)
	g.mu.Unlock()
}
