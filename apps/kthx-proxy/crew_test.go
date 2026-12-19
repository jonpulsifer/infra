package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"io"
	"math/big"
	"net"
	"net/http"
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
	srv := crewServer(ln.Addr().String())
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
				// Observe TLS rejection from the server, not certificate validation by the client.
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
