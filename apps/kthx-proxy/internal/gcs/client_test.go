package gcs

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestEmulatorClientStatAndGet(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/storage/v1/b/test-bucket/o/demo/.kthx":
			if r.URL.Query().Get("alt") == "media" {
				w.Header().Set("Content-Type", "application/json")
				w.Write([]byte(`{}`))
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(map[string]any{
				"name":       "demo/.kthx",
				"generation": "42",
				"size":       "2",
				"metadata": map[string]string{
					"kthx-visibility": "unlisted",
				},
			})
		case "/storage/v1/b/test-bucket/o/demo/index.html":
			if r.URL.Query().Get("alt") == "media" {
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				w.Header().Set("ETag", `"abc"`)
				w.Header().Set("X-Goog-Generation", "99")
				w.Write([]byte("<h1>hi</h1>"))
				return
			}
			w.WriteHeader(http.StatusNotFound)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	t.Setenv("STORAGE_EMULATOR_HOST", srv.URL)
	client, err := NewClientFromEnv(srv.Client())
	if err != nil {
		t.Fatalf("NewClientFromEnv: %v", err)
	}

	meta, err := client.Stat(context.Background(), "test-bucket", "demo/.kthx")
	if err != nil {
		t.Fatalf("Stat: %v", err)
	}
	if meta.Generation != "42" || meta.Metadata["kthx-visibility"] != "unlisted" {
		t.Fatalf("unexpected meta: %+v", meta)
	}

	obj, err := client.Get(context.Background(), "test-bucket", "demo/index.html")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if string(obj.Body) != "<h1>hi</h1>" || obj.Generation != "99" || obj.ETag != `"abc"` {
		t.Fatalf("unexpected obj: %+v body=%q", obj.ObjectMeta, string(obj.Body))
	}

	if _, err := client.Stat(context.Background(), "test-bucket", "missing/.kthx"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
}

func TestExternalAccountTokenExchangeAndCache(t *testing.T) {
	var stsCalls atomic.Int32
	var iamCalls atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/sts":
			stsCalls.Add(1)
			if err := r.ParseForm(); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if r.Form.Get("scope") != "https://www.googleapis.com/auth/iam" {
				t.Error("the exchange must authorize the IAM Credentials API")
			}
			if r.Form.Get("subject_token") != "proj-jwt-1" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			json.NewEncoder(w).Encode(map[string]any{
				"access_token": "sts-tok",
				"expires_in":   3600,
			})
		case "/iam":
			iamCalls.Add(1)
			if r.Header.Get("Authorization") != "Bearer sts-tok" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			json.NewEncoder(w).Encode(map[string]any{
				"accessToken": "gcs-tok-123",
				"expireTime":  time.Now().Add(time.Hour).UTC().Format(time.RFC3339),
			})
		case "/storage/v1/b/b1/o/a/index.html":
			if r.Header.Get("Authorization") != "Bearer gcs-tok-123" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "text/plain")
			w.Write([]byte("ok"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	dir := t.TempDir()
	tokPath := filepath.Join(dir, "gcp-token")
	if err := os.WriteFile(tokPath, []byte("proj-jwt-1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	credPath := filepath.Join(dir, "gcp-credentials.json")
	credJSON, _ := json.Marshal(map[string]any{
		"type":                              "external_account",
		"audience":                          "//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/p/providers/o",
		"subject_token_type":                "urn:ietf:params:oauth:token-type:jwt",
		"token_url":                         srv.URL + "/sts",
		"service_account_impersonation_url": srv.URL + "/iam",
		"credential_source": map[string]any{
			"file": tokPath,
		},
	})
	if err := os.WriteFile(credPath, credJSON, 0o600); err != nil {
		t.Fatal(err)
	}

	t.Setenv("STORAGE_EMULATOR_HOST", "")
	t.Setenv("GOOGLE_APPLICATION_CREDENTIALS", credPath)

	client, err := NewClientFromEnv(srv.Client())
	if err != nil {
		t.Fatalf("NewClientFromEnv: %v", err)
	}
	client.baseURL = srv.URL

	for range 3 {
		obj, err := client.Get(context.Background(), "b1", "a/index.html")
		if err != nil {
			t.Fatalf("Get: %v", err)
		}
		if string(obj.Body) != "ok" {
			t.Fatalf("unexpected body %q", string(obj.Body))
		}
	}

	if stsCalls.Load() != 1 || iamCalls.Load() != 1 {
		t.Fatalf("expected 1 STS and 1 IAM call, got sts=%d iam=%d", stsCalls.Load(), iamCalls.Load())
	}
}
