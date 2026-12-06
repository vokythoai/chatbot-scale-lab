package memory

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	maxMemoriesPerUser = 50
	minRecallCosine    = 0.25
)

// PGVectorStore stores per-user long-term episodic memories in PostgreSQL + pgvector,
// strictly isolated by user_id with ACID guarantees, deduplication, and per-user row cap.
type PGVectorStore struct {
	pool *pgxpool.Pool
}

func NewPGVectorStore(ctx context.Context, dsn string) (*PGVectorStore, error) {
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = 8
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	store := &PGVectorStore{pool: pool}
	if err := store.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return store, nil
}

func (s *PGVectorStore) Close() {
	if s.pool != nil {
		s.pool.Close()
	}
}

func (s *PGVectorStore) migrate(ctx context.Context) error {
	cctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	ddl := fmt.Sprintf(`
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS user_memories (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    summary TEXT NOT NULL,
    summary_hash TEXT NOT NULL DEFAULT '',
    embedding vector(%d) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE user_memories ADD COLUMN IF NOT EXISTS summary_hash TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_user_memories_user_id ON user_memories (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_memories_user_hash ON user_memories (user_id, summary_hash) WHERE summary_hash <> '';
`, EmbedDim)

	_, err := s.pool.Exec(cctx, ddl)
	return err
}

func hashSummary(s string) string {
	norm := strings.Join(strings.Fields(strings.ToLower(strings.TrimSpace(s))), " ")
	sum := sha256.Sum256([]byte(norm))
	return hex.EncodeToString(sum[:16])
}

func (s *PGVectorStore) SaveMemory(ctx context.Context, userID, summary string) error {
	vecLit := FormatPGVector(EmbedText(summary))
	sumHash := hashSummary(summary)
	_, err := s.pool.Exec(ctx, `
		INSERT INTO user_memories (user_id, summary, summary_hash, embedding)
		VALUES ($1, $2, $3, $4::vector)
		ON CONFLICT (user_id, summary_hash) WHERE summary_hash <> '' DO UPDATE
		SET created_at = NOW()
	`, userID, summary, sumHash, vecLit)
	if err != nil {
		return err
	}
	// Keep table bounded per user (evict oldest beyond maxMemoriesPerUser)
	_, _ = s.pool.Exec(ctx, `
		DELETE FROM user_memories
		WHERE id IN (
			SELECT id FROM user_memories
			WHERE user_id = $1
			ORDER BY created_at DESC
			OFFSET $2
		)
	`, userID, maxMemoriesPerUser)
	return nil
}

// Recall returns top-K semantically relevant long-term memories (cosine score >= minRecallCosine)
// scoped strictly to userID.
func (s *PGVectorStore) Recall(ctx context.Context, userID, query string, limit int) ([]MemoryFact, error) {
	if limit <= 0 {
		limit = 3
	}
	vecLit := FormatPGVector(EmbedText(query))
	rows, err := s.pool.Query(ctx, `
		SELECT id, user_id, summary, 1 - (embedding <=> $2::vector) AS score, created_at
		FROM user_memories
		WHERE user_id = $1 AND (1 - (embedding <=> $2::vector)) >= $3
		ORDER BY embedding <=> $2::vector
		LIMIT $4
	`, userID, vecLit, minRecallCosine, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []MemoryFact
	for rows.Next() {
		var f MemoryFact
		if err := rows.Scan(&f.ID, &f.UserID, &f.Summary, &f.Score, &f.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}
