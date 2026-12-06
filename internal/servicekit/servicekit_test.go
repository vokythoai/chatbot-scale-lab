package servicekit

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestExtractAndVerifySignedIdentity(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/chat", nil)
	req.RemoteAddr = "10.0.0.5:54321"

	if got := ExtractIdentity(req, ""); got != "10.0.0.5" {
		t.Fatalf("expected IP without port, got %q", got)
	}
	if got := ExtractIdentity(req, "user-42"); got != "user-42" {
		t.Fatalf("expected fallback userID, got %q", got)
	}

	// Unsigned header must NOT pass VerifySignedIdentity
	req.Header.Set("X-Authenticated-User", "alice")
	if _, ok := VerifySignedIdentity(req, "super-secret"); ok {
		t.Fatalf("unsigned header should fail verification")
	}

	// Valid HMAC signature must pass
	req.Header.Set("X-Auth-Signature", SignUserID("alice", "super-secret"))
	if uid, ok := VerifySignedIdentity(req, "super-secret"); !ok || uid != "alice" {
		t.Fatalf("expected verified alice, got %q (%v)", uid, ok)
	}

	// Tampered signature must fail
	req.Header.Set("X-Auth-Signature", "deadbeef")
	if _, ok := VerifySignedIdentity(req, "super-secret"); ok {
		t.Fatalf("tampered signature should fail verification")
	}
}

func TestWriteJSONError(t *testing.T) {
	rr := httptest.NewRecorder()
	WriteJSONError(rr, http.StatusTooManyRequests, `{"error":"limited"}`)
	if rr.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429, got %d", rr.Code)
	}
	if ct := rr.Header().Get("Content-Type"); ct != "application/json" {
		t.Fatalf("expected application/json, got %q", ct)
	}
}
