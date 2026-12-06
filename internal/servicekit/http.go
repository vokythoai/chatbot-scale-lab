package servicekit

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync/atomic"
	"syscall"
	"time"
)

// WriteJSONError writes a JSON error payload with application/json Content-Type.
func WriteJSONError(w http.ResponseWriter, status int, payload string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(payload))
}

// SignUserID computes an HMAC-SHA256 hex signature for X-Authenticated-User verification.
func SignUserID(userID, secret string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte(userID))
	return hex.EncodeToString(mac.Sum(nil))
}

// VerifySignedIdentity validates X-Authenticated-User + X-Auth-Signature using constant-time HMAC comparison.
func VerifySignedIdentity(r *http.Request, secret string) (string, bool) {
	if secret == "" {
		return "", false
	}
	userID := r.Header.Get("X-Authenticated-User")
	sig := r.Header.Get("X-Auth-Signature")
	if userID == "" || sig == "" {
		return "", false
	}
	expected := SignUserID(userID, secret)
	if !hmac.Equal([]byte(sig), []byte(expected)) {
		return "", false
	}
	return userID, true
}

// ExtractIdentity resolves the caller identity in demo mode (when no HMAC auth secret is configured):
// explicit userID -> remote IP (without ephemeral source port). Never trusts unsigned X-Authenticated-User.
func ExtractIdentity(r *http.Request, fallbackUserID string) string {
	if fallbackUserID != "" {
		return fallbackUserID
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil && host != "" {
		return host
	}
	return r.RemoteAddr
}

// ServeWithGracefulShutdown runs srv, marks ready=false on SIGTERM/SIGINT so Kubernetes
// readiness probes fail immediately, and drains in-flight requests within drainTimeout.
func ServeWithGracefulShutdown(srv *http.Server, ready *atomic.Bool, name string, drainTimeout time.Duration, onShutdown func()) {
	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("[%s] server failed: %v", name, err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)
	<-sigCh

	if ready != nil {
		ready.Store(false)
	}
	log.Printf("[%s] SIGTERM received, failing readiness & draining (%s)...", name, drainTimeout)
	ctx, cancel := context.WithTimeout(context.Background(), drainTimeout)
	defer cancel()
	_ = srv.Shutdown(ctx)
	if onShutdown != nil {
		onShutdown()
	}
	log.Printf("[%s] shut down cleanly", name)
}
