package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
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

	"github.com/jonpulsifer/infra/apps/fleetd/attest"
	"github.com/jonpulsifer/infra/apps/fleetd/fleet"
)

func TestBootNativeStartsWithoutTinkerbellCredentials(t *testing.T) {
	dir := t.TempDir()
	write := func(name, contents string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	t.Setenv("FLEET_CLASSES", write("classes.json", `{
		"test-worker": {
			"os": "talos",
			"workload": "worker",
			"template": "test",
			"policy_profile": "test",
			"payload_kind": "talos-machineconfig"
		}
	}`))
	t.Setenv("FLEET_NETBOX_URL", "http://netbox.invalid")
	t.Setenv("FLEET_NETBOX_TOKEN_FILE", write("token", "test-token"))
	t.Setenv("FLEET_HOOKOS_URL", "http://boot.invalid/hookos.efi")
	t.Setenv("FLEET_HOOKOS_CMDLINE", "test")
	t.Setenv("FLEET_KUBE_CA_FILE", filepath.Join(dir, "missing-ca"))
	t.Setenv("FLEET_BMC", "native")
	t.Setenv("FLEET_BMC_AMT_CREDENTIAL_FILE", write("amt.json", `{"username":"test","password":"test"}`))
	t.Setenv("FLEET_BMC_STATE_FILE", filepath.Join(dir, "bmc-runs.json"))
	attempts := &fleet.Attempts{File: filepath.Join(dir, "attempts.json"), Now: time.Now}
	r, err := newFleet(attempts)
	if err != nil {
		t.Fatal(err)
	}
	if r.Kube.Client != nil || r.Kube.Workflows != attempts || r.BMC == nil {
		t.Fatal("boot/native must use local attempts and native BMC without a Tinkerbell client")
	}
	if _, err := newFleet(nil); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the Tinkerbell executor must still require its API credentials, got %v", err)
	}
}

func TestBootHandlerRoutes(t *testing.T) {
	srv := &attest.Server{V: &attest.Verifier{}, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	config := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		w.WriteHeader(http.StatusTeapot)
	})
	h := bootHandler(srv, config, nil)
	for _, c := range []struct {
		method, path string
		want         int
	}{
		{http.MethodGet, "/attest/healthz", http.StatusOK},
		{http.MethodGet, "/healthz", http.StatusOK},
		{http.MethodGet, "/talos/config?uuid=x&code=y", http.StatusTeapot},
		{http.MethodHead, "/talos/config?uuid=x&code=y", http.StatusMethodNotAllowed},
		{http.MethodGet, "/seed?uuid=x&code=y", http.StatusTeapot},
		{http.MethodHead, "/seed?uuid=x&code=y", http.StatusMethodNotAllowed},
		{http.MethodGet, "/devid/SERIAL", http.StatusNotFound},
		{http.MethodGet, "/v1/attest", http.StatusNotFound},
		{http.MethodGet, "/", http.StatusNotFound},
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(c.method, c.path, nil))
		if w.Code != c.want {
			t.Errorf("%s %s: %d, want %d", c.method, c.path, w.Code, c.want)
		}
	}
}

func writeCert(t *testing.T, dir, cn string) (string, string) {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: cn}, NotBefore: time.Now(), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	kder, _ := x509.MarshalECPrivateKey(key)
	cert, keyPath := filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	_ = os.WriteFile(cert, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600)
	_ = os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kder}), 0o600)
	return cert, keyPath
}

func TestKeyPairFollowsARenewal(t *testing.T) {
	dir := t.TempDir()
	cert, key := writeCert(t, dir, "first")
	kp := &keyPair{cert: cert, key: key}
	c, err := kp.get(nil)
	if err != nil {
		t.Fatal(err)
	}
	first := c.Certificate[0]
	writeCert(t, dir, "second")
	later := time.Now().Add(time.Hour)
	_ = os.Chtimes(cert, later, later)
	kp.checked = time.Time{}
	if c, _ := kp.get(nil); string(c.Certificate[0]) == string(first) {
		t.Fatal("the renewed certificate was not served")
	}
	_ = os.WriteFile(cert, []byte("junk"), 0o600)
	_ = os.Chtimes(cert, later.Add(time.Hour), later.Add(time.Hour))
	kp.checked = time.Time{}
	if c, err := kp.get(nil); err != nil || c == nil {
		t.Fatalf("a broken renewal dropped the certificate: %v", err)
	}
}

func TestBootListenerWaitsForItsCertificate(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	dir := t.TempDir()
	kp := &keyPair{cert: filepath.Join(dir, "cert.pem"), key: filepath.Join(dir, "key.pem")}
	srv := &attest.Server{V: &attest.Verifier{}, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	s := &http.Server{Handler: bootHandler(srv, http.NotFoundHandler(), nil)}
	confirmAcks(s)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go serveBoot(ctx, slog.New(slog.NewTextHandler(io.Discard, nil)), s, addr, kp, 20*time.Millisecond)
	defer s.Close()

	client := &http.Client{Timeout: time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, ForceAttemptHTTP2: true}}
	time.Sleep(100 * time.Millisecond)
	if resp, err := client.Get("https://" + addr + "/healthz"); err == nil {
		resp.Body.Close()
		t.Fatal("the boot listener answered with no certificate")
	}
	writeCert(t, dir, "enroll")
	deadline := time.Now().Add(5 * time.Second)
	for {
		resp, err := client.Get("https://" + addr + "/healthz")
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode != http.StatusOK || resp.ProtoMajor != 1 {
				t.Fatalf("healthz: %d over %s", resp.StatusCode, resp.Proto)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the boot listener never came up: %v", err)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
