package main

import (
	"bufio"
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func TestRelayForwardsToVerifiedPeer(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/talk/device" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = io.WriteString(w, "voice")
	}))
	defer server.Close()
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	path := filepath.Join(t.TempDir(), "relay.sock")
	read, write := io.Pipe()
	defer read.Close()
	done := make(chan error, 1)
	go func() {
		err := relay(path, server.Listener.Addr().String(), &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}, write)
		write.Close()
		done <- err
	}()
	if line, err := bufio.NewReader(read).ReadString('\n'); err != nil || line != "ready\n" {
		t.Fatalf("relay not ready: %q (%v)", line, err)
	}
	conn, err := net.DialTimeout("unix", path, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodGet, server.URL+"/talk/device", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := req.Write(conn); err != nil {
		t.Fatal(err)
	}
	res, err := http.ReadResponse(bufio.NewReader(conn), req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if res.StatusCode != 200 || string(body) != "voice" || err != nil {
		t.Fatalf("unexpected response: %d %q (%v)", res.StatusCode, body, err)
	}
	conn.Close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestRelayRejectsUnverifiedPeerBeforeReady(t *testing.T) {
	server := httptest.NewTLSServer(http.NotFoundHandler())
	defer server.Close()
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	for name, config := range map[string]*tls.Config{
		"untrusted certificate": {RootCAs: x509.NewCertPool()},
		"wrong hostname":        {RootCAs: roots, ServerName: "wrong.invalid"},
	} {
		t.Run(name, func(t *testing.T) {
			var ready bytes.Buffer
			err := relay(filepath.Join(t.TempDir(), "relay.sock"), server.Listener.Addr().String(), config, &ready)
			var certErr *tls.CertificateVerificationError
			if !errors.As(err, &certErr) || ready.Len() != 0 {
				t.Fatalf("want verification failure before ready, got %v and %q", err, ready.String())
			}
		})
	}
}
