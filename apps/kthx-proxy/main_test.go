package main

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/people"
)

func TestRegistryRecoversWithoutUserTraffic(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if requests.Add(1) == 1 {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_, _ = w.Write([]byte(`{"people":[]}`))
	}))
	defer server.Close()

	store := people.NewStore("", server.URL, nil)
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	loadPeople(ctx, store, slog.Default(), time.Millisecond)
	if !store.Ready() || requests.Load() != 2 {
		t.Fatal("expected readiness to recover after the second registry request")
	}
}
