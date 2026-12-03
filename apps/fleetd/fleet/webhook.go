package fleet

import (
	"crypto/hmac"
	"crypto/sha512"
	"encoding/hex"
	"io"
	"log"
	"net/http"
)

type Webhook struct {
	Secret  []byte
	Trigger chan<- string
	Metrics *Metrics
}

func (h *Webhook) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if len(h.Secret) == 0 {
		http.Error(w, "no webhook secret is configured", http.StatusServiceUnavailable)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		http.Error(w, "read", http.StatusBadRequest)
		return
	}
	mac := hmac.New(sha512.New, h.Secret)
	mac.Write(body)
	want := hex.EncodeToString(mac.Sum(nil))
	if !hmac.Equal([]byte(want), []byte(r.Header.Get("X-Hook-Signature"))) {
		h.Metrics.WebhookRejected.Add(1)
		http.Error(w, "bad signature", http.StatusUnauthorized)
		return
	}
	h.Metrics.WebhookAccepted.Add(1)
	select {
	case h.Trigger <- "webhook":
	default:
	}
	w.WriteHeader(http.StatusAccepted)
	if _, err := io.WriteString(w, "reconcile queued\n"); err != nil {
		log.Printf("webhook reply: %v", err)
	}
}
