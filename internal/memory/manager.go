package memory

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

// cachePersonaMonotonicScript atomically updates the cached persona hash only when:
//   - cache is empty, OR
//   - an authoritative persisted DynamoDB write ("ddb", v>0) supersedes a fallback ("fb") entry, OR
//   - a fallback write ("fb") supersedes a negative-cached default ("ddb", v==0), OR
//   - same source ("ddb" vs "ddb", or "fb" vs "fb") and incoming version >= cached version.
var cachePersonaMonotonicScript = redis.NewScript(`
local curV = tonumber(redis.call("HGET", KEYS[1], "v") or "-1")
local curSrc = redis.call("HGET", KEYS[1], "src") or ""
local newV = tonumber(ARGV[1])
local newSrc = ARGV[2]
local allow = curSrc == ""
	or (newSrc == "ddb" and curSrc == "fb" and newV > 0)
	or (newSrc == "fb" and curSrc == "ddb" and curV == 0)
	or (newSrc == curSrc and newV >= curV)
if allow then
	redis.call("HSET", KEYS[1], "v", ARGV[1], "src", newSrc, "data", ARGV[3])
	redis.call("EXPIRE", KEYS[1], tonumber(ARGV[4]))
	return 1
end
return 0
`)

// Manager coordinates the 3-tier Agentic Memory architecture with background self-healing
// and graceful queue draining on shutdown:
//  1. Hot (Redis/Valkey): version-monotonic persona cache (including negative caching) + sliding session buffer
//  2. Warm (Floci DynamoDB + Postgres pgvector): per-user Persona & semantic Long-Term Memory
//  3. Cold (Floci S3): async non-blocking JSONL turn archive (zero TTFT impact)
type Manager struct {
	rdb         *redis.Client
	awsEndpoint string
	awsRegion   string
	pgDSN       string

	backendMu     sync.RWMutex
	backendClosed bool
	floci         *FlociClient
	pg            *PGVectorStore

	enqueueMu sync.Mutex
	closed    bool
	asyncCh   chan TurnArchive
	wg        sync.WaitGroup
	initCtx   context.Context
	initStop  context.CancelFunc
	once      sync.Once

	onArchive func()
	onError   func()
}

func NewManager(ctx context.Context, rdb *redis.Client, awsEndpoint, awsRegion, pgDSN string, onArchive, onError func()) *Manager {
	initCtx, initStop := context.WithCancel(ctx)
	m := &Manager{
		rdb:         rdb,
		awsEndpoint: awsEndpoint,
		awsRegion:   awsRegion,
		pgDSN:       pgDSN,
		asyncCh:     make(chan TurnArchive, 256),
		initCtx:     initCtx,
		initStop:    initStop,
		onArchive:   onArchive,
		onError:     onError,
	}

	// Connect immediately when ready; self-heal in background with backoff if infra starts slightly later
	m.tryConnect(initCtx)
	if (awsEndpoint != "" && m.getFloci() == nil) || (pgDSN != "" && m.getPG() == nil) {
		go m.retryConnectLoop()
	}

	for i := 0; i < 2; i++ {
		m.wg.Add(1)
		go m.backgroundLoop()
	}
	return m
}

func (m *Manager) getFloci() *FlociClient {
	m.backendMu.RLock()
	defer m.backendMu.RUnlock()
	return m.floci
}

func (m *Manager) getPG() *PGVectorStore {
	m.backendMu.RLock()
	defer m.backendMu.RUnlock()
	return m.pg
}

func (m *Manager) tryConnect(ctx context.Context) {
	if m.awsEndpoint != "" && m.getFloci() == nil {
		if fc, err := NewFlociClient(ctx, m.awsEndpoint, m.awsRegion); err != nil {
			log.Printf("[memory] floci not ready yet (will retry): %v", err)
		} else {
			m.backendMu.Lock()
			if !m.backendClosed {
				m.floci = fc
			}
			m.backendMu.Unlock()
			log.Printf("[memory] connected Floci AWS emulator (DynamoDB=%s, S3=%s) at %s", PersonaTableName, ArchiveBucketName, m.awsEndpoint)
		}
	}
	if m.pgDSN != "" && m.getPG() == nil {
		if pg, err := NewPGVectorStore(ctx, m.pgDSN); err != nil {
			log.Printf("[memory] pgvector not ready yet (will retry): %v", err)
		} else {
			m.backendMu.Lock()
			closed := m.backendClosed
			if !closed {
				m.pg = pg
			}
			m.backendMu.Unlock()
			if closed {
				pg.Close()
				return
			}
			log.Printf("[memory] connected PostgreSQL + pgvector long-term memory store")
		}
	}
}

func (m *Manager) retryConnectLoop() {
	backoff := 1 * time.Second
	for {
		if (m.awsEndpoint == "" || m.getFloci() != nil) && (m.pgDSN == "" || m.getPG() != nil) {
			return
		}
		select {
		case <-m.initCtx.Done():
			return
		case <-time.After(backoff):
			m.tryConnect(m.initCtx)
			backoff *= 2
			if backoff > 15*time.Second {
				backoff = 15 * time.Second
			}
		}
	}
}

// Close stops accepting new async turns and drains all queued turns before closing PG pools.
func (m *Manager) Close() {
	m.once.Do(func() {
		m.initStop()
		m.enqueueMu.Lock()
		m.closed = true
		close(m.asyncCh)
		m.enqueueMu.Unlock()

		done := make(chan struct{})
		go func() {
			m.wg.Wait()
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(8 * time.Second):
			log.Printf("[memory] async drain timeout reached; exiting cleanly")
		}

		m.backendMu.Lock()
		m.backendClosed = true
		pg := m.pg
		m.pg = nil
		m.backendMu.Unlock()
		if pg != nil {
			pg.Close()
		}
	})
}

func personaCacheKey(userID string) string {
	return "persona:h:" + userID
}

func (m *Manager) GetPersona(ctx context.Context, userID string) UserPersona {
	if m.rdb != nil {
		if raw, err := m.rdb.HGet(ctx, personaCacheKey(userID), "data").Result(); err == nil {
			var p UserPersona
			if json.Unmarshal([]byte(raw), &p) == nil && p.UserID != "" {
				return p
			}
		}
	}

	if fc := m.getFloci(); fc != nil {
		cctx, cancel := context.WithTimeout(ctx, 1*time.Second)
		defer cancel()
		if p, found, err := fc.GetPersona(cctx, userID); err == nil {
			if found {
				p.Source = "ddb"
				m.cachePersona(ctx, p, "ddb", 2*time.Minute)
				return p
			}
			// Negative-cache default persona (version 0) briefly (30s); monotonic Lua script
			// prevents this from ever overwriting a real persisted persona (version >= 1).
			def := DefaultPersona(userID)
			m.cachePersona(ctx, def, "ddb", 30*time.Second)
			return def
		}
	}

	return DefaultPersona(userID)
}

func (m *Manager) UpsertPersona(ctx context.Context, p UserPersona) (UserPersona, error) {
	if p.Name == "" {
		p.Name = p.UserID
	}
	if p.Language == "" {
		p.Language = "en"
	}
	if fc := m.getFloci(); fc != nil {
		var err error
		p, err = fc.UpsertPersona(ctx, p)
		if err != nil {
			return p, err
		}
		p.Source = "ddb"
		m.cachePersona(ctx, p, "ddb", 2*time.Minute)
		return p, nil
	}
	// Fallback when Floci is unavailable: allocate monotonic version in Redis so
	// multiple replicas and pod restarts never lose updates against the versioned cache.
	p.Version = 1
	p.Source = "fb"
	if m.rdb != nil {
		if seq, err := m.rdb.Incr(ctx, "persona:fbseq:"+p.UserID).Result(); err == nil && seq > 0 {
			p.Version = int(seq)
		}
		if !m.cachePersona(ctx, p, "fb", 2*time.Minute) {
			return p, fmt.Errorf("cannot persist fallback persona while authoritative DynamoDB cache is active")
		}
	}
	return p, nil
}

func (m *Manager) cachePersona(ctx context.Context, p UserPersona, src string, ttl time.Duration) bool {
	if m.rdb == nil {
		return true
	}
	ttlSec := int(ttl.Seconds())
	if ttlSec < 1 {
		ttlSec = 1
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return false
	}
	res, err := cachePersonaMonotonicScript.Run(ctx, m.rdb, []string{personaCacheKey(p.UserID)}, p.Version, src, string(raw), ttlSec).Int()
	return err == nil && res == 1
}

func (m *Manager) RecallMemories(ctx context.Context, userID, query string, limit int) []MemoryFact {
	pg := m.getPG()
	if pg == nil {
		return nil
	}
	cctx, cancel := context.WithTimeout(ctx, 600*time.Millisecond)
	defer cancel()
	facts, err := pg.Recall(cctx, userID, query, limit)
	if err != nil {
		log.Printf("[memory] pgvector recall failed for %s: %v", userID, err)
		return nil
	}
	return facts
}

// CacheScope returns a cache partition key isolated by user identity, persona source
// (default vs fallback vs DynamoDB), and persona version so fallback and DynamoDB versions never collide.
func CacheScope(userID string, persona UserPersona) string {
	src := persona.Source
	if src == "" {
		if persona.Version == 0 {
			src = "default"
		} else {
			src = "ddb"
		}
	}
	return fmt.Sprintf("%s|%s:v%d", userID, src, persona.Version)
}

// BuildPersonalizedPrompt combines persona instructions + recalled long-term facts + user query.
func BuildPersonalizedPrompt(persona UserPersona, facts []MemoryFact, userPrompt string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "[Persona: role=%s, tone=%s, lang=%s | %s]\n",
		persona.Role, persona.Tone, persona.Language, persona.SystemPrompt)
	if len(facts) > 0 {
		b.WriteString("[Recalled User Memory]\n")
		for _, f := range facts {
			fmt.Fprintf(&b, "- %s\n", f.Summary)
		}
	}
	fmt.Fprintf(&b, "[User] %s", userPrompt)
	return b.String()
}

// EnqueuePostTurn schedules async S3 archiving and long-term memory persistence without blocking TTFT.
func (m *Manager) EnqueuePostTurn(turn TurnArchive) {
	m.enqueueMu.Lock()
	defer m.enqueueMu.Unlock()
	if m.closed {
		return
	}
	select {
	case m.asyncCh <- turn:
	default:
		if m.onError != nil {
			m.onError()
		}
	}
}

func (m *Manager) backgroundLoop() {
	defer m.wg.Done()
	for turn := range m.asyncCh {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		if pg := m.getPG(); pg != nil && len([]rune(strings.TrimSpace(turn.Prompt))) >= 8 {
			summary := fmt.Sprintf("User asked about: %s", TruncateRunes(turn.Prompt, 140))
			if err := pg.SaveMemory(ctx, turn.UserID, summary); err != nil {
				log.Printf("[memory] pgvector SaveMemory failed: %v", err)
				if m.onError != nil {
					m.onError()
				}
			}
		}
		if fc := m.getFloci(); fc != nil {
			if _, err := fc.ArchiveTurn(ctx, turn); err != nil {
				log.Printf("[memory] Floci S3 ArchiveTurn failed: %v", err)
				if m.onError != nil {
					m.onError()
				}
			} else if m.onArchive != nil {
				m.onArchive()
			}
		}
		cancel()
	}
}

// TruncateRunes truncates on valid UTF-8 rune boundaries (safe for Vietnamese/CJK multi-byte strings).
func TruncateRunes(s string, maxRunes int) string {
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes]) + "..."
}
