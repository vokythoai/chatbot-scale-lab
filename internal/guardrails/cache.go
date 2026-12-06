package guardrails

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

// SemanticCache provides bounded, tenant-scoped normalized prompt caching with optional Redis sharing.
type SemanticCache struct {
	mu         sync.RWMutex
	ttl        time.Duration
	maxEntries int
	entries    map[string]cacheEntry
	rdb        *redis.Client
}

type cacheEntry struct {
	answer    string
	expiresAt time.Time
}

func NewSemanticCache(ttl time.Duration) *SemanticCache {
	return &SemanticCache{
		ttl:        ttl,
		maxEntries: 2048,
		entries:    make(map[string]cacheEntry),
	}
}

func (c *SemanticCache) WithRedis(rdb *redis.Client) *SemanticCache {
	c.rdb = rdb
	return c
}

func NormalizePromptKey(scope, prompt string) string {
	fields := strings.Fields(strings.ToLower(strings.TrimSpace(prompt)))
	joined := strings.ToLower(strings.TrimSpace(scope)) + "|" + strings.Join(fields, " ")
	sum := sha256.Sum256([]byte(joined))
	return hex.EncodeToString(sum[:16])
}

func (c *SemanticCache) Get(scope, prompt string) (string, bool) {
	key := NormalizePromptKey(scope, prompt)
	if c.rdb != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
		defer cancel()
		if val, err := c.rdb.Get(ctx, "scache:"+key).Result(); err == nil {
			return val, true
		}
	}

	now := time.Now()
	c.mu.RLock()
	e, ok := c.entries[key]
	c.mu.RUnlock()
	if !ok {
		return "", false
	}
	if now.After(e.expiresAt) {
		c.mu.Lock()
		delete(c.entries, key)
		c.mu.Unlock()
		return "", false
	}
	return e.answer, true
}

func (c *SemanticCache) Set(scope, prompt, answer string) {
	if strings.TrimSpace(answer) == "" {
		return
	}
	key := NormalizePromptKey(scope, prompt)
	if c.rdb != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
		defer cancel()
		_ = c.rdb.Set(ctx, "scache:"+key, answer, c.ttl).Err()
	}

	now := time.Now()
	c.mu.Lock()
	if len(c.entries) >= c.maxEntries {
		for k, v := range c.entries {
			if now.After(v.expiresAt) {
				delete(c.entries, k)
			}
		}
		for len(c.entries) >= c.maxEntries {
			for k := range c.entries {
				delete(c.entries, k)
				break
			}
		}
	}
	c.entries[key] = cacheEntry{
		answer:    answer,
		expiresAt: now.Add(c.ttl),
	}
	c.mu.Unlock()
}
