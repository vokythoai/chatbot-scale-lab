package memory

import (
	"fmt"
	"hash/fnv"
	"math"
	"strings"
	"time"
)

const EmbedDim = 16

// UserPersona represents per-user profile, tone, and RBAC scope stored in DynamoDB (Floci locally)
// and cached hot in Redis/Valkey.
type UserPersona struct {
	UserID       string `json:"user_id"`
	Name         string `json:"name"`
	Role         string `json:"role"`
	Tone         string `json:"tone"`
	Language     string `json:"language"`
	SystemPrompt string `json:"system_prompt"`
	Version      int    `json:"version"`
	Source       string `json:"source,omitempty"`
}

func DefaultPersona(userID string) UserPersona {
	return UserPersona{
		UserID:       userID,
		Name:         userID,
		Role:         "engineer",
		Tone:         "concise and practical",
		Language:     "en",
		SystemPrompt: "You are a helpful cloud-native AI assistant.",
		Version:      0,
		Source:       "default",
	}
}

// MemoryFact represents a long-term episodic/semantic fact stored per user in PostgreSQL + pgvector.
type MemoryFact struct {
	ID        int64     `json:"id"`
	UserID    string    `json:"user_id"`
	Summary   string    `json:"summary"`
	Score     float64   `json:"score"`
	CreatedAt time.Time `json:"created_at"`
}

// TurnArchive is written asynchronously as JSONL to S3/R2 (Floci locally) for cold audit & fine-tuning.
type TurnArchive struct {
	Timestamp  time.Time `json:"timestamp"`
	UserID     string    `json:"user_id"`
	SessionID  string    `json:"session_id"`
	PersonaVer int       `json:"persona_version"`
	Prompt     string    `json:"prompt"`
	Reply      string    `json:"reply"`
}

// EmbedText generates a deterministic unit-normalized 16-dim bag-of-tokens embedding so pgvector
// similarity search runs 100% locally without requiring an external embedding API key.
func EmbedText(text string) []float32 {
	vec := make([]float32, EmbedDim)
	tokens := strings.Fields(strings.ToLower(text))
	if len(tokens) == 0 {
		vec[0] = 1
		return vec
	}
	for _, tok := range tokens {
		tok = strings.Trim(tok, ".,!?;:\"'()[]{}")
		if len(tok) < 2 {
			continue
		}
		h := fnv.New32a()
		_, _ = h.Write([]byte(tok))
		sum := h.Sum32()
		idx := int(sum % EmbedDim)
		sign := float32(1)
		if (sum>>8)&1 == 1 {
			sign = -1
		}
		vec[idx] += sign
	}
	var normSq float64
	for _, v := range vec {
		normSq += float64(v * v)
	}
	if normSq == 0 {
		vec[0] = 1
		return vec
	}
	inv := float32(1.0 / math.Sqrt(normSq))
	for i := range vec {
		vec[i] *= inv
	}
	return vec
}

// FormatPGVector encodes a float32 slice into pgvector's literal syntax: "[0.1,0.2,...]".
func FormatPGVector(vec []float32) string {
	var b strings.Builder
	b.WriteByte('[')
	for i, v := range vec {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, "%.6f", v)
	}
	b.WriteByte(']')
	return b.String()
}
