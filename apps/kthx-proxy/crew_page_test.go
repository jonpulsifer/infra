package main

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCrewPage(t *testing.T) {
	for _, c := range []struct {
		method, path, mode string
		status             int
		html               bool
	}{
		{"GET", "/", "navigate", 503, true},
		{"GET", "/thread", "navigate", 502, true},
		{"GET", "/internal/auth/tailscale/callback", "navigate", 504, true},
		{"GET", "/api/mate/me", "navigate", 503, false},
		{"GET", "/", "cors", 503, false},
		{"POST", "/", "navigate", 503, false},
		{"GET", "/", "navigate", 403, false},
		{"GET", "/", "navigate", 200, false}} {
		r := httptest.NewRequest(c.method, c.path, nil)
		r.Host = crewTLSHost
		r.TLS = &tls.ConnectionState{ServerName: crewTLSHost}
		r.Header.Set("Accept", "text/html")
		r.Header.Set("Sec-Fetch-Mode", c.mode)
		w := httptest.NewRecorder()
		crewHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Encoding", "gzip")
			w.WriteHeader(c.status)
			_, _ = w.Write([]byte("original"))
		})).ServeHTTP(w, r)
		want := "original"
		if c.html {
			want = crewPage
			if w.Header().Get("Content-Encoding") != "" || w.Header().Get("Cache-Control") != "no-store" {
				t.Errorf("unexpected headers for %+v", c)
			}
		}
		if w.Code != c.status || w.Body.String() != want {
			t.Errorf("unexpected response for %+v", c)
		}
	}
}
