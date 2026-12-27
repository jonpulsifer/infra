package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"io"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCrewTLS(t *testing.T) {
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	leaf := &x509.Certificate{
		SerialNumber: big.NewInt(1), DNSNames: []string{crewTLSHost},
		NotBefore: now.Add(-time.Minute), NotAfter: now.Add(time.Minute),
	}
	der, err := x509.CreateCertificate(rand.Reader, leaf, leaf, pub, key)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(cert)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := crewServer(ln.Addr().String(), nil)
	srv.TLSConfig.Certificates = []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}
	done := make(chan error, 1)
	go func() { done <- srv.ServeTLS(ln, "", "") }()
	t.Cleanup(func() {
		_ = srv.Close()
		if err := <-done; err != http.ErrServerClosed {
			t.Errorf("ServeTLS: %v", err)
		}
	})

	for _, tc := range []struct {
		name, sni, host, method, target string
		want                            int
	}{
		{"health", crewTLSHost, crewTLSHost, "GET", "/healthz", 200},
		{"wrong SNI", "other.example", crewTLSHost, "GET", "/healthz", 0},
		{"absent SNI", "", crewTLSHost, "GET", "/healthz", 0},
		{"uppercase SNI", "CREW.kthx.dev", crewTLSHost, "GET", "/healthz", 0},
		{"wrong Host", crewTLSHost, "other.example", "GET", "/healthz", 421},
		{"Host with port", crewTLSHost, crewTLSHost + ":443", "GET", "/healthz", 421},
		{"uppercase Host", crewTLSHost, "CREW.kthx.dev", "GET", "/healthz", 421},
		{"HEAD", crewTLSHost, crewTLSHost, "HEAD", "/healthz", 405},
		{"POST", crewTLSHost, crewTLSHost, "POST", "/healthz", 405},
		{"query", crewTLSHost, crewTLSHost, "GET", "/healthz?x=1", 404},
		{"encoded path", crewTLSHost, crewTLSHost, "GET", "/%68ealthz", 404},
		{"login", crewTLSHost, crewTLSHost, "GET", "/__crew/login", 404},
		{"root", crewTLSHost, crewTLSHost, "GET", "/", 404},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.want == 0 {
				conn, err := tls.DialWithDialer(&net.Dialer{Timeout: 3 * time.Second}, "tcp", ln.Addr().String(), &tls.Config{
					ServerName: tc.sni, InsecureSkipVerify: true,
				})
				if err == nil {
					_ = conn.Close()
					t.Fatal("unexpected TLS handshake success")
				}
				return
			}
			tr := &http.Transport{TLSClientConfig: &tls.Config{ServerName: tc.sni, RootCAs: roots}}
			defer tr.CloseIdleConnections()
			client := &http.Client{Transport: tr, Timeout: 3 * time.Second}
			req, err := http.NewRequest(tc.method, "https://"+ln.Addr().String()+tc.target, nil)
			if err != nil {
				t.Fatal(err)
			}
			req.Host = tc.host
			req.Header.Set("X-Forwarded-Host", crewTLSHost)
			res, err := client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			if res.StatusCode != tc.want {
				t.Fatalf("status = %d, want %d", res.StatusCode, tc.want)
			}
			route, backend := res.Header.Get("X-Crew-Route"), res.Header.Get("X-Crew-Backend")
			if tc.want == 200 {
				body, err := io.ReadAll(res.Body)
				if err != nil || string(body) != "ok\n" || route != "private-health" || backend != "crew-proxy" {
					t.Fatalf("body = %q, markers = %q/%q, read error = %v", body, route, backend, err)
				}
			} else if route != "" || backend != "" {
				t.Fatalf("rejected request returned markers %q/%q", route, backend)
			}
		})
	}
}

func TestNativeCrewApp(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	t.Setenv("CREW_OIDC_ENABLED", "false")
	if app, err := nativeCrewApp(ctx, slog.Default()); app != nil || err != nil {
		t.Fatalf("disabled mode: handler=%v error=%v", app, err)
	}
	t.Setenv("CREW_OIDC_ENABLED", "yes")
	if app, err := nativeCrewApp(ctx, slog.Default()); app != nil || err == nil {
		t.Fatal("invalid switch accepted")
	}
	t.Setenv("CREW_OIDC_ENABLED", "true")
	t.Setenv("ENGINE_UPSTREAM", "")
	t.Setenv("MATE_UPSTREAM", "")
	if app, err := nativeCrewApp(ctx, slog.Default()); app != nil || err == nil {
		t.Fatal("missing upstream accepted")
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/internal/people" {
			t.Errorf("unauthenticated request reached upstream: %s", r.URL.Path)
		}
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer upstream.Close()
	t.Setenv("MATE_UPSTREAM", upstream.URL)
	t.Setenv("ENGINE_UPSTREAM", upstream.URL)
	t.Setenv("CREW_OIDC_ISSUER", "https://issuer.example")
	t.Setenv("CREW_HOST", "ignored.example")
	dir := t.TempDir()
	for _, name := range []string{"MATE_TOKEN_FILE", "ENGINE_TOKEN_FILE", "CREW_OIDC_CLIENT_ID_FILE", "CREW_OIDC_CLIENT_SECRET_FILE"} {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte("test-value"), 0600); err != nil {
			t.Fatal(err)
		}
		t.Setenv(name, path)
	}
	t.Setenv("CREW_OIDC_CLIENT_SECRET_FILE", filepath.Join(dir, "missing"))
	if app, err := nativeCrewApp(ctx, slog.Default()); app != nil || err == nil {
		t.Fatal("missing OIDC credential accepted")
	}
	t.Setenv("CREW_OIDC_CLIENT_SECRET_FILE", filepath.Join(dir, "CREW_OIDC_CLIENT_SECRET_FILE"))
	t.Setenv("CREW_SESSION_UPSTREAM", upstream.URL+"/bad")
	if _, err := nativeCrewApp(ctx, slog.Default()); err == nil {
		t.Fatal("invalid session upstream accepted")
	}
	t.Setenv("CREW_SESSION_UPSTREAM", upstream.URL)
	app, err := nativeCrewApp(ctx, slog.Default())
	if err != nil || app == nil {
		t.Fatalf("enabled mode: handler=%v error=%v", app, err)
	}
	for _, pair := range [][2]string{{upstream.URL, ""}, {"", filepath.Join(dir, "MATE_TOKEN_FILE")}, {upstream.URL + "/bad", filepath.Join(dir, "MATE_TOKEN_FILE")}, {upstream.URL, filepath.Join(dir, "missing")}} {
		t.Setenv("KTHX_UPSTREAM", pair[0])
		t.Setenv("KTHX_TOKEN_FILE", pair[1])
		if _, err := nativeCrewApp(ctx, slog.Default()); err == nil {
			t.Fatal("invalid sites configuration accepted")
		}
	}
	t.Setenv("KTHX_UPSTREAM", upstream.URL)
	t.Setenv("KTHX_TOKEN_FILE", filepath.Join(dir, "MATE_TOKEN_FILE"))
	app, err = nativeCrewApp(ctx, slog.Default())
	if err != nil {
		t.Fatal(err)
	}
	srv := crewServer(":0", app)
	if srv.WriteTimeout != 0 || srv.ReadHeaderTimeout <= 0 || srv.IdleTimeout <= 0 {
		t.Fatal("unexpected timeout configuration")
	}
	for _, tc := range []struct {
		path, host string
		want       int
	}{
		{"/", crewTLSHost, http.StatusSeeOther},
		{"/", "ignored.example", http.StatusMisdirectedRequest},
		{"/api/mate/threads", crewTLSHost, http.StatusUnauthorized},
		{"/api/kthx-sites", crewTLSHost, http.StatusUnauthorized},
		{"/internal/auth/tailscale/callback", crewTLSHost, http.StatusForbidden},
		{"/readyz", crewTLSHost, http.StatusServiceUnavailable},
		{"/healthz", crewTLSHost, http.StatusOK},
		{"/healthz?x=1", crewTLSHost, http.StatusNotFound},
		{"/%68ealthz", crewTLSHost, http.StatusNotFound},
	} {
		r := httptest.NewRequest(http.MethodGet, "https://"+tc.host+tc.path, nil)
		r.TLS.ServerName = crewTLSHost
		r.RequestURI = tc.path
		r.Header.Set("X-Forwarded-Host", crewTLSHost)
		r.Header.Set("Tailscale-User-Login", "spoof@example.org")
		if tc.path == "/" {
			r.Header.Set("Accept", "text/html")
			r.Header.Set("Sec-Fetch-Mode", "navigate")
		}
		w := httptest.NewRecorder()
		srv.Handler.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Errorf("%s %s: status %d, want %d", tc.host, tc.path, w.Code, tc.want)
		}
		if tc.want == http.StatusSeeOther && w.Header().Get("Location") != "/__crew/login" {
			t.Errorf("unexpected sign-in redirect: %q", w.Header().Get("Location"))
		}
	}
}
