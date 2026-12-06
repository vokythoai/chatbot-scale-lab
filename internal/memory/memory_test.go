package memory

import (
	"math"
	"strings"
	"testing"
	"unicode/utf8"
)

func cosine(a, b []float32) float64 {
	var dot float64
	for i := range a {
		dot += float64(a[i] * b[i])
	}
	return dot
}

func TestEmbedTextDeterministicAndNormalized(t *testing.T) {
	v1 := EmbedText("How does KEDA scale vLLM chatbots on Kubernetes?")
	v2 := EmbedText("How does KEDA scale vLLM chatbots on Kubernetes?")
	v3 := EmbedText("Recipe for chocolate banana bread")

	if len(v1) != EmbedDim {
		t.Fatalf("expected dim=%d, got %d", EmbedDim, len(v1))
	}
	if sim := cosine(v1, v2); math.Abs(sim-1.0) > 1e-4 {
		t.Fatalf("expected identical text cosine=1.0, got %.4f", sim)
	}
	if sim := cosine(v1, v3); sim > 0.85 {
		t.Fatalf("expected unrelated texts to have lower similarity, got %.4f", sim)
	}

	lit := FormatPGVector(v1)
	if !strings.HasPrefix(lit, "[") || !strings.HasSuffix(lit, "]") {
		t.Fatalf("invalid pgvector literal: %s", lit)
	}
}

func TestTruncateRunesVietnameseUTF8Safe(t *testing.T) {
	vi := "Triển khai kiến trúc KEDA để tự động mở rộng hệ thống chatbot tiếng Việt có trí nhớ dài hạn trên PostgreSQL và Floci DynamoDB/S3 rất mượt mà!"
	out := TruncateRunes(vi, 40)
	if !utf8.ValidString(out) {
		t.Fatalf("truncated string produced invalid UTF-8: %q", out)
	}
	if !strings.HasSuffix(out, "...") {
		t.Fatalf("expected ellipsis suffix, got %q", out)
	}
}

func TestCacheScopeAndPromptAssembly(t *testing.T) {
	def := DefaultPersona("alice")
	if def.Version != 0 {
		t.Fatalf("expected DefaultPersona version=0 to stay distinct from first persisted version=1, got %d", def.Version)
	}
	p1 := UserPersona{UserID: "alice", Role: "SRE", Tone: "direct", Language: "vi", SystemPrompt: "Be crisp.", Version: 1, Source: "ddb"}
	p1Fallback := p1
	p1Fallback.Source = "fb"
	p2 := p1
	p2.Version = 2

	if CacheScope("alice", def) == CacheScope("alice", p1) {
		t.Fatalf("default persona and first persisted persona must use distinct semantic cache scopes")
	}
	if CacheScope("alice", p1) == CacheScope("alice", p1Fallback) {
		t.Fatalf("DynamoDB and fallback personas with same numeric version must use distinct semantic cache scopes")
	}
	if CacheScope("alice", p1) == CacheScope("alice", p2) {
		t.Fatalf("persona version bump must change semantic cache scope")
	}

	enriched := BuildPersonalizedPrompt(p1, []MemoryFact{{Summary: "Prefers Go over Python"}}, "Explain KEDA")
	if !strings.Contains(enriched, "role=SRE") || !strings.Contains(enriched, "Prefers Go over Python") {
		t.Fatalf("expected persona and recalled memories in enriched prompt, got:\n%s", enriched)
	}
}
