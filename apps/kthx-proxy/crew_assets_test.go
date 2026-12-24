package main

import (
	"encoding/json"
	"fmt"
	"image/png"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
)

func TestCrewInstallAssets(t *testing.T) {
	app := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(401) })
	get := func(handler http.Handler, method, host, path string, status int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "https://"+host+path, nil)
		r.TLS.ServerName = crewTLSHost
		r.RequestURI = path
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: got %d, want %d", method, path, w.Code, status)
		}
		return w
	}
	handler := crewHandler(app)
	const path = "/__crew/manifest.webmanifest"
	w := get(handler, "GET", crewTLSHost, path, 200)
	var manifest struct {
		Name, ID, Scope, Display string
		Start                    string `json:"start_url"`
		Icons                    []struct{ Src, Sizes, Purpose string }
		Shortcuts                []struct{ URL string }
	}
	if w.Header().Get("Content-Type") != "application/manifest+json" || json.Unmarshal(w.Body.Bytes(), &manifest) != nil || manifest.Name != "Crew" || manifest.ID != "/" || manifest.Scope != "/" || manifest.Start != "/mate" || manifest.Display != "standalone" {
		t.Fatal("bad Crew manifest")
	}
	var shortcuts []string
	for _, s := range manifest.Shortcuts {
		shortcuts = append(shortcuts, s.URL)
	}
	if !slices.Equal(shortcuts, []string{"/mate", "/mate/sessions", "/mate/automations"}) {
		t.Errorf("unexpected shortcuts: %v", shortcuts)
	}
	checkIcon := func(src string) string {
		t.Helper()
		w := get(handler, "GET", crewTLSHost, "/__crew/"+src, 200)
		cfg, err := png.DecodeConfig(w.Body)
		if err != nil || w.Header().Get("Content-Type") != "image/png" {
			t.Fatalf("bad icon %s", src)
		}
		return fmt.Sprintf("%dx%d", cfg.Width, cfg.Height)
	}
	if checkIcon("icon-180.png") != "180x180" {
		t.Error("wrong touch icon size")
	}
	sizes := map[string]bool{}
	for _, icon := range manifest.Icons {
		if checkIcon(icon.Src) != icon.Sizes {
			t.Errorf("wrong dimensions for %s", icon.Src)
		}
		sizes[icon.Sizes+icon.Purpose] = true
	}
	if !sizes["192x192"] || !sizes["512x512"] || !sizes["512x512maskable"] {
		t.Error("missing launcher icons")
	}
	worker := get(handler, "GET", crewTLSHost, "/crew-sw.js", 200)
	if worker.Header().Get("Content-Type") != "text/javascript; charset=utf-8" || worker.Header().Get("Cache-Control") != "no-cache" || worker.Body.Len() == 0 {
		t.Error("wrong worker response")
	}
	for _, p := range []string{path, "/crew-sw.js", "/__crew/icon-192.png"} {
		get(crewHandler(nil), "GET", crewTLSHost, p, 404)
		get(handler, "GET", "other.example", p, 421)
		get(handler, "POST", crewTLSHost, p, 405)
		get(handler, "GET", crewTLSHost, p+"?other", 401)
	}
	for _, p := range []string{"/", "/mate", "/__crew/other", "/__crew/%69con-192.png", "/api/mate/me", "/internal/auth/session"} {
		get(handler, "GET", crewTLSHost, p, 401)
	}
}
