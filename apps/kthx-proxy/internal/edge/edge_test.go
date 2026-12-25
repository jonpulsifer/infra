package edge

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/gcs"
)

type fakeStore struct {
	mu       sync.Mutex
	objects  map[string]*gcs.Object
	statHits map[string]int
	getHits  map[string]int
}

func newFakeStore() *fakeStore {
	return &fakeStore{
		objects:  make(map[string]*gcs.Object),
		statHits: make(map[string]int),
		getHits:  make(map[string]int),
	}
}

func (f *fakeStore) put(bucket, object, body, contentType, generation string, meta map[string]string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := bucket + "/" + object
	f.objects[key] = &gcs.Object{
		ObjectMeta: gcs.ObjectMeta{
			Name:        object,
			ContentType: contentType,
			Generation:  generation,
			Size:        int64(len(body)),
			Metadata:    meta,
		},
		Body: []byte(body),
	}
}

func (f *fakeStore) Stat(_ context.Context, bucket, object string) (*gcs.ObjectMeta, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := bucket + "/" + object
	f.statHits[key]++
	obj, ok := f.objects[key]
	if !ok {
		return nil, gcs.ErrNotFound
	}
	copyMeta := obj.ObjectMeta
	return &copyMeta, nil
}

func (f *fakeStore) Get(_ context.Context, bucket, object string) (*gcs.Object, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := bucket + "/" + object
	f.getHits[key]++
	obj, ok := f.objects[key]
	if !ok {
		return nil, gcs.ErrNotFound
	}
	return obj, nil
}

func mintCookieValue(key, site, id, name string, exp int64) string {
	rawPayload, _ := json.Marshal(map[string]any{
		"s":  site,
		"id": id,
		"n":  name,
		"e":  exp,
	})
	payload := base64.RawURLEncoding.EncodeToString(rawPayload)
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte("hh:" + payload))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return payload + "." + sig
}

func TestEdgeStaticCacheAndPreview(t *testing.T) {
	store := newFakeStore()
	store.put("bkt", "demo/.kthx", "{}", "application/json", "1", map[string]string{
		"kthx-visibility": "unlisted",
	})
	store.put("bkt", "demo/index.html", "<h1>hello</h1>", "text/html; charset=utf-8", "10", nil)
	store.put("bkt", "demo/sub/index.html", "<h1>sub</h1>", "text/html; charset=utf-8", "11", nil)
	store.put("bkt", "demo/404.html", "<h1>custom 404</h1>", "text/html; charset=utf-8", "12", nil)

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	}))
	defer upstream.Close()
	upURL, _ := url.Parse(upstream.URL)

	now := time.Unix(1_700_000_000, 0)
	h := NewHandler(Config{
		Zone:         "kthx.dev",
		SitesBucket:  "bkt",
		KthxUpstream: upURL,
		Store:        store,
		MeKey:        "current-key",
		Now:          func() time.Time { return now },
	})

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://demo.kthx.dev/healthz", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "ok\n" {
		t.Fatalf("unexpected healthz: %d %q", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "http://other.invalid/", nil)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown host, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://demo.kthx.dev/.kthx", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for dotfile, got %d", rec.Code)
	}

	for range 2 {
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://demo.kthx.dev/", nil))
		if rec.Code != http.StatusOK || rec.Body.String() != "<h1>hello</h1>" {
			t.Fatalf("unexpected root response: %d %q", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("X-Frame-Options") != "" {
			t.Fatalf("expected no X-Frame-Options header, got %q", rec.Header().Get("X-Frame-Options"))
		}
		if rec.Header().Get("Cache-Control") != "no-cache" {
			t.Fatalf("expected no-cache, got %q", rec.Header().Get("Cache-Control"))
		}
	}
	if store.statHits["bkt/demo/.kthx"] != 2 || store.getHits["bkt/demo/index.html"] != 1 {
		t.Fatalf("expected two marker reads and one object read, got stat=%d get=%d", store.statHits["bkt/demo/.kthx"], store.getHits["bkt/demo/index.html"])
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://demo.kthx.dev/?_preview=123", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected preview response: %d cc=%q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	if store.statHits["bkt/demo/.kthx"] != 3 || store.getHits["bkt/demo/index.html"] != 2 {
		t.Fatalf("expected _preview bypass, got stat=%d get=%d", store.statHits["bkt/demo/.kthx"], store.getHits["bkt/demo/index.html"])
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://demo.kthx.dev/sub/", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "<h1>sub</h1>" {
		t.Fatalf("unexpected sub/ response: %d %q", rec.Code, rec.Body.String())
	}

	for range 2 {
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://demo.kthx.dev/missing", nil))
		if rec.Code != http.StatusNotFound || rec.Body.String() != "<h1>custom 404</h1>" {
			t.Fatalf("expected custom 404, got %d %q", rec.Code, rec.Body.String())
		}
	}
}

func TestEdgeAPIProxyAndInternalListener(t *testing.T) {
	store := newFakeStore()
	store.put("bkt", "priv/.kthx", "{}", "application/json", "5", map[string]string{
		"kthx-visibility": "household",
	})

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != "priv.internal.kthx.dev" || r.Header.Get("X-Kthx-Internal-Site") != "1" {
			t.Errorf("missing internal site binding: %q", r.Host)
		}
		switch {
		case r.URL.Path == "/api/ai":
			if r.Header.Get("CF-Connecting-IP") != "" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("data: ok\n\n"))
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
		case strings.HasPrefix(r.URL.Path, "/_internal/private-site/priv/"):
			if r.Header.Get("CF-Connecting-IP") != "" {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			w.Header().Set("X-Frame-Options", "DENY")
			w.Header().Set("Cache-Control", "private, no-store")
			_, _ = io.WriteString(w, "private:"+r.URL.Path)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()
	upURL, _ := url.Parse(upstream.URL)

	now := time.Unix(1_700_000_000, 0)
	cfg := Config{
		Zone:          "kthx.dev",
		SitesBucket:   "bkt",
		KthxUpstream:  upURL,
		Store:         store,
		MeKey:         "new-key",
		MePreviousKey: "old-key",
		Now:           func() time.Time { return now },
	}

	public := NewHandler(cfg)
	cfg.InternalOnly = true
	h := NewHandler(cfg)
	for _, host := range []string{"priv.kthx.dev", "priv.internal.kthx.dev"} {
		for _, path := range []string{"/app/", "/api/ai", "/files/doc", "/api/ws"} {
			req := httptest.NewRequest(http.MethodGet, "http://"+host+path, nil)
			req.Header.Set("X-Kthx-Internal-Site", "1")
			req.AddCookie(&http.Cookie{Name: HouseholdCookieName, Value: mintCookieValue("old-key", "priv", "u1", "Jon", now.Unix()+60)})
			rec := httptest.NewRecorder()
			public.ServeHTTP(rec, req)
			if rec.Code != http.StatusNotFound || rec.Header().Get("Cache-Control") != "no-store" || strings.Contains(rec.Body.String(), "open-site") {
				t.Fatalf("public request for %s%s: %d %q", host, path, rec.Code, rec.Body.String())
			}
		}
	}

	apiReq := httptest.NewRequest(http.MethodPost, "http://edge/api/ai", strings.NewReader(`{}`))
	apiReq.Host = "priv.internal.kthx.dev"
	apiReq.Header.Set("CF-Connecting-IP", "198.51.100.1")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, apiReq)
	if rec.Code != http.StatusOK || rec.Body.String() != "data: ok\n\n" {
		t.Fatalf("unexpected api proxy response: %d %q", rec.Code, rec.Body.String())
	}

	validReq := httptest.NewRequest(http.MethodGet, "http://priv.internal.kthx.dev/sub/index.html", nil)
	validReq.Header.Set("CF-Connecting-IP", "198.51.100.1")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, validReq)
	if rec.Code != http.StatusOK || rec.Body.String() != "private:/_internal/private-site/priv/sub/index.html" {
		t.Fatalf("unexpected private site response: %d %q", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-Frame-Options") != "" {
		t.Fatalf("expected X-Frame-Options stripped, got %q", rec.Header().Get("X-Frame-Options"))
	}
}

func mintLoginCookieValue(key, site, id, name, login string, exp int64) string {
	rawPayload, _ := json.Marshal(map[string]any{
		"s":  site,
		"id": id,
		"n":  name,
		"l":  login,
		"e":  exp,
	})
	payload := base64.RawURLEncoding.EncodeToString(rawPayload)
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte("hh:" + payload))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return payload + "." + sig
}

func TestEdgePrivateVisibilityAndHeaderStripping(t *testing.T) {
	store := newFakeStore()
	store.put("bkt", "secret/.kthx", "{}", "application/json", "1", map[string]string{
		"kthx-visibility": "private",
		"kthx-owner":      "alice@example.test",
	})

	var sawSpoofed string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sawSpoofed = r.Header.Get("X-Kthx-Owner-Login") + "|" + r.Header.Get("X-Kthx-Proxy-Auth")
		if strings.HasPrefix(r.URL.Path, "/_internal/private-site/secret/") {
			person, ok := VerifyHouseholdCookie(r, "secret", "new-key", "", time.Unix(1_700_000_000, 0))
			if !ok || (person.Login != "alice@example.test" && person.Login != "admin@example.test") {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_, _ = io.WriteString(w, "acl:"+r.URL.Path)
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer upstream.Close()
	upURL, _ := url.Parse(upstream.URL)

	now := time.Unix(1_700_000_000, 0)
	h := NewHandler(Config{
		Zone:         "kthx.dev",
		SitesBucket:  "bkt",
		KthxUpstream: upURL,
		Store:        store,
		MeKey:        "new-key",
		Now:          func() time.Time { return now },
	})

	legacyReq := httptest.NewRequest(http.MethodGet, "http://secret.kthx.dev/", nil)
	legacyReq.AddCookie(&http.Cookie{Name: HouseholdCookieName, Value: mintCookieValue("new-key", "secret", "u1", "Jon", now.Unix()+60)})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, legacyReq)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 when cookie lacks login claim, got %d", rec.Code)
	}

	other := httptest.NewRequest(http.MethodGet, "http://secret.kthx.dev/", nil)
	other.AddCookie(&http.Cookie{Name: HouseholdCookieName, Value: mintLoginCookieValue("new-key", "secret", "u2", "Other", "bob@example.test", now.Unix()+60)})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, other)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("a signed-in non-owner must not open a private site, got %d", rec.Code)
	}

	admin := httptest.NewRequest(http.MethodGet, "http://secret.kthx.dev/", nil)
	admin.AddCookie(&http.Cookie{Name: HouseholdCookieName, Value: mintLoginCookieValue("new-key", "secret", "u3", "Admin", "admin@example.test", now.Unix()+60)})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, admin)
	if rec.Code != http.StatusOK {
		t.Fatalf("server-approved admin should pass the edge, got %d", rec.Code)
	}

	loginReq := httptest.NewRequest(http.MethodGet, "http://secret.kthx.dev/app/", nil)
	loginReq.Header.Set("X-Kthx-Owner-Login", "attacker@evil.test")
	loginReq.Header.Set("X-Kthx-Proxy-Auth", "Bearer forged")
	loginReq.AddCookie(&http.Cookie{Name: HouseholdCookieName, Value: mintLoginCookieValue("new-key", "secret", "u1", "Jon", "alice@example.test", now.Unix()+60)})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, loginReq)
	if rec.Code != http.StatusOK || rec.Body.String() != "acl:/_internal/private-site/secret/app/" {
		t.Fatalf("unexpected private site response: %d %q", rec.Code, rec.Body.String())
	}
	if sawSpoofed != "|" {
		t.Fatalf("expected spoofed X-Kthx-* headers stripped, got %q", sawSpoofed)
	}

	bearerReq := httptest.NewRequest(http.MethodGet, "http://secret.kthx.dev/", nil)
	bearerReq.Header.Set("Authorization", "Bearer kthx_st_token123")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("management tokens must not open private sites, got %d", rec.Code)
	}
}

func TestEdgeVisibilityTighteningWithWarmObjectCache(t *testing.T) {
	for _, from := range []string{"public", "unlisted"} {
		for _, to := range []string{"household", "private"} {
			t.Run(from+"_to_"+to, func(t *testing.T) {
				store := newFakeStore()
				setVisibility := func(visibility string) {
					store.put("bkt", "demo/.kthx", "{}", "application/json", "1", map[string]string{
						"kthx-visibility": visibility,
					})
				}
				setVisibility(from)
				const body = "<h1>cached content</h1>"
				store.put("bkt", "demo/index.html", body, "text/html", "10", nil)
				h := NewHandler(Config{
					SitesBucket: "bkt",
					Store:       store,
					Now:         func() time.Time { return time.Unix(1_700_000_000, 0) },
				})
				request := func() *httptest.ResponseRecorder {
					rec := httptest.NewRecorder()
					h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://demo.kthx.dev/", nil))
					return rec
				}
				for range 2 {
					if rec := request(); rec.Code != http.StatusOK || rec.Body.String() != body {
						t.Fatalf("expected public content, got %d %q", rec.Code, rec.Body.String())
					}
				}

				setVisibility(to)
				want := http.StatusUnauthorized
				if to == "household" {
					want = http.StatusNotFound
				}
				if rec := request(); rec.Code != want || rec.Header().Get("Cache-Control") != "no-store" || strings.Contains(rec.Body.String(), body) {
					t.Fatalf("expected immediate denial without cached content, got %d %q cache-control=%q", rec.Code, rec.Body.String(), rec.Header().Get("Cache-Control"))
				}
				if stat, get := store.statHits["bkt/demo/.kthx"], store.getHits["bkt/demo/index.html"]; stat != 3 || get != 1 {
					t.Fatalf("expected three marker reads and one object read, got stat=%d get=%d", stat, get)
				}
			})
		}
	}
}

func TestDirectRestrictedLinkOffersConsoleHandoff(t *testing.T) {
	for _, visibility := range []string{"household", "private"} {
		store := newFakeStore()
		store.put("bkt", "vault/.kthx", "{}", "application/json", "1", map[string]string{visibilityKey: visibility})
		h := NewHandler(Config{Store: store, SitesBucket: "bkt", ConsoleHosts: []string{"one.test", "two.test"}})
		req := httptest.NewRequest(http.MethodGet, "https://vault.kthx.dev/sub/?one=1&two=2", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if visibility == "household" {
			if rec.Code != http.StatusNotFound || strings.Contains(rec.Body.String(), "open-site") {
				t.Fatal("internal site must not offer a console handoff")
			}
			continue
		}
		if rec.Code != http.StatusUnauthorized || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("missing session must not serve site content")
		}
		if !strings.Contains(rec.Body.String(), ">Open site</a>") || !strings.Contains(rec.Body.String(), "<details><summary") {
			t.Fatal("show one primary action with alternate consoles collapsed")
		}
		for _, host := range h.cfg.ConsoleHosts {
			if !strings.Contains(rec.Body.String(), "https://"+host+"/open-site/vault?next=%2Fsub%2F%3Fone%3D1%26two%3D2") {
				t.Errorf("missing link through %s", host)
			}
		}
	}
}

func TestPrivateTLS(t *testing.T) {
	store := newFakeStore()
	h := NewHandler(Config{Store: store, SitesBucket: "bkt", PrivateTLS: true, ConsoleHosts: []string{"one.test", "two.test"}})
	for _, tc := range []struct {
		host, sni, visibility, method string
		status                        int
	}{
		{"vault", "vault", "private", "GET", 302},
		{"vault", "vault", "private", "POST", 401},
		{"vault", "other", "private", "GET", 421},
		{"crew", "crew", "private", "GET", 421},
		{"vault", "vault", "public", "GET", 404},
		{"vault", "vault", "unlisted", "GET", 404},
		{"vault", "vault", "household", "GET", 404},
	}{
		store.put("bkt", tc.host+"/.kthx", "{}", "application/json", "1", map[string]string{visibilityKey: tc.visibility})
		req := httptest.NewRequest(tc.method, "https://"+tc.host+".kthx.dev/sub/?a=1&b=2", nil)
		req.TLS.ServerName = tc.sni + ".kthx.dev"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.status {
			t.Fatalf("%+v: got %d", tc, rec.Code)
		}
		if tc.status == 302 && (rec.Header().Get("Location") != "https://one.test/open-site/vault?next=%2Fsub%2F%3Fa%3D1%26b%3D2" || rec.Header().Get("Cache-Control") != "no-store" || rec.Body.Len() != 0) {
			t.Fatal("unexpected handoff")
		}
	}
}

func TestSharedEdgePrivateNavigation(t *testing.T) {
	store := newFakeStore()
	store.put("bkt", "vault/.kthx", "{}", "application/json", "1", map[string]string{visibilityKey: "private"})
	h := NewHandler(Config{Store: store, SitesBucket: "bkt", ConsoleHosts: []string{"one.test", "two.test"}})
	for _, tc := range []struct {
		method, mode, dest, site, user string
		redirect                       bool
	}{
		{"GET", "navigate", "document", "same-site", "", true},
		{"GET", "navigate", "document", "cross-site", "?1", true},
		{"GET", "navigate", "document", "cross-site", "", false},
		{"GET", "navigate", "iframe", "same-site", "?1", false},
		{"GET", "cors", "empty", "same-site", "", false},
		{"POST", "navigate", "document", "same-site", "?1", false},
	} {
		req := httptest.NewRequest(tc.method, "https://vault.kthx.dev/deep%20link/?a=1&b=2", nil)
		req.Header.Set("Sec-Fetch-Mode", tc.mode)
		req.Header.Set("Sec-Fetch-Dest", tc.dest)
		req.Header.Set("Sec-Fetch-Site", tc.site)
		req.Header.Set("Sec-Fetch-User", tc.user)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
			t.Fatal("missing private response headers")
		}
		location := rec.Header().Get("Location")
		if tc.redirect {
			if rec.Code != 302 || location != "https://one.test/open-site/vault?next=%2Fdeep%2520link%2F%3Fa%3D1%26b%3D2" || rec.Body.Len() != 0 {
				t.Errorf("%+v: expected direct handoff, got %d %q", tc, rec.Code, location)
			}
		} else if rec.Code != 401 || location != "" {
			t.Errorf("%+v: unexpected handoff", tc)
		}
	}
}
