package console

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/people"
	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/tokens"
)

type stubPeople struct {
	reg *people.Registry
}

func (s *stubPeople) Ready() bool { return s.reg != nil }

func (s *stubPeople) Lookup(_ context.Context, login string) (people.Person, bool, bool) {
	p, ok := s.reg.LookupLogin(login)
	if !ok {
		return people.Person{}, false, false
	}
	return p, s.reg.IsAdmin(p), true
}

func (s *stubPeople) PrimaryAdmin(_ context.Context) (people.Person, bool) {
	return s.reg.PrimaryAdmin()
}

func mustRegistry(t *testing.T) *people.Registry {
	t.Helper()
	reg, err := people.Parse([]byte(`{
		"people": [
			{"id": "alice", "name": "Alice", "logins": ["alice@example.test"], "profile": "operator", "admin": true},
			{"id": "bob", "name": "Bob", "logins": ["bob@example.test"], "profile": "investigator", "admin": false}
		]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	return reg
}

func mustURL(t *testing.T, raw string) *url.URL {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func newTestHandler(t *testing.T, engine, mate, kthx *httptest.Server) *Handler {
	t.Helper()
	return NewHandler(Config{
		TailnetHost:    "kthx.tailnet.test",
		ControlHost:    "kthx.lolwtf.ca",
		TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")},
		EngineUpstream: mustURL(t, engine.URL),
		MateUpstream:   mustURL(t, mate.URL),
		KthxUpstream:   mustURL(t, kthx.URL),
		People:         &stubPeople{reg: mustRegistry(t)},
		EngineToken:    tokens.StaticSource("eng-tok"),
		MateToken:      tokens.StaticSource("mate-tok"),
		KthxToken:      tokens.StaticSource("kthx-tok"),
	})
}

func TestStripsSpoofedHeadersAndInjectsVerifiedRoles(t *testing.T) {
	var engHeaders, mateHeaders, kthxHeaders http.Header
	var matePath, kthxPath, engHost, mateHost string

	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		engHeaders = r.Header.Clone()
		engHost = r.Host
		_, _ = w.Write([]byte("engine-ok"))
	}))
	defer engine.Close()

	mate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mateHeaders = r.Header.Clone()
		matePath = r.URL.Path
		mateHost = r.Host
		_, _ = w.Write([]byte("mate-ok"))
	}))
	defer mate.Close()

	kthx := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		kthxHeaders = r.Header.Clone()
		kthxPath = r.URL.Path
		_, _ = w.Write([]byte("kthx-ok"))
	}))
	defer kthx.Close()

	proxy := httptest.NewServer(newTestHandler(t, engine, mate, kthx))
	defer proxy.Close()

	req, _ := http.NewRequest(http.MethodGet, proxy.URL+"/api/commands/listApps", nil)
	req.Host = "kthx.tailnet.test"
	req.Header.Set("Tailscale-User-Login", "bob@example.test")
	req.Header.Set("X-Kthx-Role", "admin")
	req.Header.Set("X-Kthx-Person-Id", "alice")
	req.Header.Set("X-Mate-Person", "alice")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	if engHost != "kthx.tailnet.test" {
		t.Fatalf("engHost = %q, want preserved tailnet host", engHost)
	}
	if engHeaders.Get("X-Kthx-Proxy-Auth") != "Bearer eng-tok" ||
		engHeaders.Get("X-Kthx-Person-Id") != "bob" ||
		engHeaders.Get("X-Kthx-Role") != "member" {
		t.Fatalf("unexpected engine headers: %+v", engHeaders)
	}
	if engHeaders.Get("X-Mate-Person") != "" {
		t.Fatalf("expected spoofed X-Mate-Person stripped, got %q", engHeaders.Get("X-Mate-Person"))
	}

	req2, _ := http.NewRequest(http.MethodGet, proxy.URL+"/api/mate/me", nil)
	req2.Host = "kthx.tailnet.test"
	req2.Header.Set("Tailscale-User-Login", "alice@example.test")
	req2.Header.Set("Tailscale-User-Name", "=?utf-8?q?Alice_B=C3=BCller?=")
	req2.Header.Set("X-Mate-Person-Name", "Spoofed")
	req2.Header.Set("X-Mate-Person", "bob")
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp2.Body.Close()
	if matePath != "/api/me" || mateHost != "kthx.tailnet.test" {
		t.Fatalf("matePath=%q mateHost=%q", matePath, mateHost)
	}
	if mateHeaders.Get("X-Mate-Proxy-Auth") != "Bearer mate-tok" ||
		mateHeaders.Get("X-Mate-Person") != "alice" ||
		mateHeaders.Get("X-Mate-Person-Name") != "Alice Büller" ||
		mateHeaders.Get("Tailscale-User-Name") != "" ||
		mateHeaders.Get("X-Mate-Login") != "alice@example.test" {
		t.Fatalf("unexpected mate headers: %+v", mateHeaders)
	}

	req3, _ := http.NewRequest(http.MethodGet, proxy.URL+"/api/kthx-sites/demo/files", nil)
	req3.Host = "kthx.tailnet.test"
	req3.Header.Set("Tailscale-User-Login", "bob@example.test")
	resp3, err := http.DefaultClient.Do(req3)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp3.Body.Close()
	if kthxPath != "/api/internal/sites/demo/files" {
		t.Fatalf("kthxPath = %q, want /api/internal/sites/demo/files", kthxPath)
	}
	if kthxHeaders.Get("X-Kthx-Proxy-Auth") != "Bearer kthx-tok" ||
		kthxHeaders.Get("X-Kthx-Owner-Login") != "bob@example.test" ||
		kthxHeaders.Get("X-Kthx-Person-Login") != "bob@example.test" ||
		kthxHeaders.Get("X-Kthx-Principal-Kind") != "human" ||
		kthxHeaders.Get("X-Kthx-Role") != "member" {
		t.Fatalf("unexpected kthx headers: %+v", kthxHeaders)
	}

	req4, _ := http.NewRequest(http.MethodGet, proxy.URL+"/api/kthx-grants?subject=coder-agent@kthx.dev", nil)
	req4.Host = "kthx.tailnet.test"
	req4.Header.Set("Tailscale-User-Login", "alice@example.test")
	req4.Header.Set("X-Kthx-Principal-Kind", "agent")
	resp4, err := http.DefaultClient.Do(req4)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp4.Body.Close()
	if kthxPath != "/api/internal/grants" {
		t.Fatalf("kthxPath = %q, want /api/internal/grants", kthxPath)
	}
	if kthxHeaders.Get("X-Kthx-Principal-Kind") != "human" {
		t.Fatalf("expected X-Kthx-Principal-Kind human, got %q", kthxHeaders.Get("X-Kthx-Principal-Kind"))
	}
}

func TestConsoleRejectsCrossOriginWritesAndWebSockets(t *testing.T) {
	h := NewHandler(Config{ControlHost: "kthx.example.test", TailnetHost: "kthx.tailnet.test"})
	for _, host := range []string{"kthx.example.test", "kthx.tailnet.test"} {
		for _, method := range []string{http.MethodPost, http.MethodGet} {
			req := httptest.NewRequest(method, "https://"+host+"/", nil)
			if method == http.MethodGet {
				req.Header.Set("Upgrade", "websocket")
			}
			req.Header.Set("Origin", "https://sibling.example.test")
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "cross-origin") {
				t.Fatalf("%s %s: status %d, body %s", method, host, rec.Code, rec.Body)
			}
			req.Header.Set("Origin", "https://"+host)
			if !consoleOriginAllowed(req) {
				t.Fatalf("%s %s: same-origin request refused", method, host)
			}
		}
	}
}

func TestRejectsUntrustedPeerAndUnlistedLoginOnTailnetHost(t *testing.T) {
	dummy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer dummy.Close()

	h := NewHandler(Config{
		TailnetHost:    "kthx.tailnet.test",
		TrustedProxies: []netip.Prefix{netip.MustParsePrefix("10.42.0.0/16")},
		EngineUpstream: mustURL(t, dummy.URL),
		MateUpstream:   mustURL(t, dummy.URL),
		KthxUpstream:   mustURL(t, dummy.URL),
		People:         &stubPeople{reg: mustRegistry(t)},
		EngineToken:    tokens.StaticSource("eng-tok"),
		MateToken:      tokens.StaticSource("mate-tok"),
		KthxToken:      tokens.StaticSource("kthx-tok"),
	})

	req := httptest.NewRequest(http.MethodGet, "http://kthx.tailnet.test/", nil)
	req.RemoteAddr = "192.168.1.50:1234"
	req.Header.Set("Tailscale-User-Login", "alice@example.test")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("untrusted peer code = %d, want 403", rec.Code)
	}

	req2 := httptest.NewRequest(http.MethodGet, "http://kthx.tailnet.test/", nil)
	req2.RemoteAddr = "10.42.0.9:1234"
	req2.Header.Set("Tailscale-User-Login", "stranger@example.test")
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusForbidden {
		t.Fatalf("unlisted login code = %d, want 403", rec2.Code)
	}
}

func TestNonTailnetHostPassesThroughWithoutProxyToken(t *testing.T) {
	var gotAuth string
	var gotMCPAuth string
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("X-Kthx-Proxy-Auth")
		gotMCPAuth = r.Header.Get("Authorization")
		_, _ = w.Write([]byte("ok"))
	}))
	defer engine.Close()

	proxy := httptest.NewServer(newTestHandler(t, engine, engine, engine))
	defer proxy.Close()

	req, _ := http.NewRequest(http.MethodPost, proxy.URL+"/mcp", strings.NewReader("{}"))
	req.Host = "kthx.lolwtf.ca"
	req.Header.Set("X-Kthx-Proxy-Auth", "Bearer forged")
	req.Header.Set("Authorization", "Bearer mcp-agent-secret")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if gotAuth != "" {
		t.Fatalf("expected X-Kthx-Proxy-Auth stripped on LAN host, got %q", gotAuth)
	}
	if gotMCPAuth != "Bearer mcp-agent-secret" {
		t.Fatalf("expected Authorization preserved, got %q", gotMCPAuth)
	}
}

func TestUnbufferedSSEStreaming(t *testing.T) {
	releaseSecond := make(chan struct{})
	mate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		flusher := w.(http.Flusher)
		_, _ = w.Write([]byte("id: 1\nevent: step\ndata: {}\n\n"))
		flusher.Flush()
		<-releaseSecond
		_, _ = w.Write([]byte("id: 2\nevent: done\ndata: {}\n\n"))
		flusher.Flush()
	}))
	defer mate.Close()

	proxy := httptest.NewServer(newTestHandler(t, mate, mate, mate))
	defer proxy.Close()

	req, _ := http.NewRequest(http.MethodGet, proxy.URL+"/api/mate/threads/t1/events", nil)
	req.Host = "kthx.tailnet.test"
	req.Header.Set("Tailscale-User-Login", "alice@example.test")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	reader := bufio.NewReader(resp.Body)
	firstLineCh := make(chan string, 1)
	go func() {
		line, _ := reader.ReadString('\n')
		firstLineCh <- line
	}()

	select {
	case line := <-firstLineCh:
		if line != "id: 1\n" {
			t.Fatalf("unexpected first SSE line %q", line)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("SSE first chunk was buffered")
	}
	close(releaseSecond)
}

func TestWebSocketUpgradeOnTalk(t *testing.T) {
	mate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/talk" || r.Header.Get("X-Mate-Person") != "alice" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		hj, ok := w.(http.Hijacker)
		if !ok {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		conn, rw, err := hj.Hijack()
		if err != nil {
			return
		}
		defer conn.Close()
		_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello-ws")
		_ = rw.Flush()
	}))
	defer mate.Close()

	proxy := httptest.NewServer(newTestHandler(t, mate, mate, mate))
	defer proxy.Close()

	u := mustURL(t, proxy.URL)
	conn, err := net.Dial("tcp", u.Host)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	_, _ = fmt.Fprintf(conn, "GET /talk HTTP/1.1\r\nHost: kthx.tailnet.test\r\nTailscale-User-Login: alice@example.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
	br := bufio.NewReader(conn)
	statusLine, err := br.ReadString('\n')
	if err != nil || !strings.Contains(statusLine, "101 Switching Protocols") {
		t.Fatalf("unexpected upgrade status %q err=%v", statusLine, err)
	}
	for {
		line, err := br.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		if line == "\r\n" {
			break
		}
	}
	payload := make([]byte, len("hello-ws"))
	if _, err := io.ReadFull(br, payload); err != nil {
		t.Fatal(err)
	}
	if string(payload) != "hello-ws" {
		t.Fatalf("payload = %q, want hello-ws", string(payload))
	}
}

func TestConsoleReservesInternalMateRoutes(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("internal route reached the upstream")
	}))
	defer upstream.Close()

	req := httptest.NewRequest(http.MethodGet, "https://kthx.tailnet.test/api/mate/internal/people", nil)
	req.RemoteAddr = "127.0.0.1:12345"
	req.Header.Set("Tailscale-User-Login", "bob@example.test")
	resp := httptest.NewRecorder()
	newTestHandler(t, upstream, upstream, upstream).ServeHTTP(resp, req)
	if resp.Code != http.StatusNotFound {
		t.Fatalf("internal route returned %d", resp.Code)
	}
}

func TestVoiceDeviceRouteDoesNotForwardBrowserIdentity(t *testing.T) {
	seen := make(chan *http.Request, 1)
	mate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen <- r.Clone(r.Context())
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer mate.Close()
	h := newTestHandler(t, mate, mate, mate)
	r := httptest.NewRequest(http.MethodGet, "https://kthx.lolwtf.ca/talk/device?thread=private", nil)
	r.Header.Set("Upgrade", "websocket")
	r.Header.Set("Connection", "Upgrade")
	r.Header.Set("Authorization", "Bearer device-token")
	r.Header.Set("Cookie", "__Host-kthx_session=session")
	r.Header.Set("X-Mate-Proxy-Auth", "forged")
	r.Header.Set("X-Mate-Person", "owner")
	response := httptest.NewRecorder()
	h.ServeHTTP(response, r)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("device upstream returned %d", response.Code)
	}
	routed := <-seen
	if routed.URL.Path != "/talk/device" || routed.URL.RawQuery != "" || routed.Header.Get("Authorization") != "Bearer device-token" {
		t.Fatal("device path, query, or token not routed as expected")
	}
	for _, name := range []string{"Cookie", "X-Mate-Proxy-Auth", "X-Mate-Person"} {
		if routed.Header.Get(name) != "" {
			t.Fatalf("unexpected forwarded header: %s", name)
		}
	}
}

func TestControlHostAuthenticatesBrowserSessionForMateAndSites(t *testing.T) {
	var sessionHosts []string
	var sessionProxyAuth []string
	var mateHeaders, kthxHeaders http.Header
	var matePath, mateHost, kthxPath string

	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/auth/session" {
			sessionHosts = append(sessionHosts, r.Host)
			sessionProxyAuth = append(sessionProxyAuth, r.Header.Get("X-Kthx-Proxy-Auth"))
			cookie := r.Header.Get("Cookie")
			if strings.Contains(cookie, "__Host-kthx_session=valid") {
				_, _ = w.Write([]byte(`{"ok":true,"value":{"principal":{"id":"usr_1","displayName":"Alice Example","kind":"human","role":"admin","personLogin":"alice@example.test"}}}`))
				return
			}
			if strings.Contains(cookie, "__Host-kthx_session=agent") {
				_, _ = w.Write([]byte(`{"ok":true,"value":{"principal":{"id":"usr_1","displayName":"Agent","kind":"agent"}}}`))
				return
			}
			_, _ = w.Write([]byte(`{"ok":true,"value":{"principal":null}}`))
			return
		}
		_, _ = w.Write([]byte("engine-ok"))
	}))
	defer engine.Close()

	mate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mateHeaders = r.Header.Clone()
		matePath = r.URL.Path
		mateHost = r.Host
		if r.URL.Path == "/talk" {
			hj, ok := w.(http.Hijacker)
			if !ok {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			conn, rw, err := hj.Hijack()
			if err != nil {
				return
			}
			defer conn.Close()
			_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nok")
			_ = rw.Flush()
			return
		}
		_, _ = w.Write([]byte("mate-ok"))
	}))
	defer mate.Close()

	kthx := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		kthxHeaders = r.Header.Clone()
		kthxPath = r.URL.Path
		_, _ = w.Write([]byte("kthx-ok"))
	}))
	defer kthx.Close()

	proxy := httptest.NewServer(newTestHandler(t, engine, mate, kthx))
	defer proxy.Close()

	req, _ := http.NewRequest(http.MethodGet, proxy.URL+"/api/mate/me", nil)
	req.Host = "kthx.lolwtf.ca"
	req.Header.Set("Cookie", "__Host-kthx_session=valid")
	req.Header.Set("X-Mate-Person", "bob")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("mate /me status = %d, want 200", resp.StatusCode)
	}
	if matePath != "/api/me" || mateHost != "kthx.lolwtf.ca" {
		t.Fatalf("matePath=%q mateHost=%q", matePath, mateHost)
	}
	if mateHeaders.Get("X-Mate-Proxy-Auth") != "Bearer mate-tok" ||
		mateHeaders.Get("X-Mate-Person") != "alice" ||
		mateHeaders.Get("X-Mate-Login") != "alice@example.test" {
		t.Fatalf("unexpected mate headers: %+v", mateHeaders)
	}

	reqSites, _ := http.NewRequest(http.MethodGet, proxy.URL+"/api/kthx-sites/demo/files", nil)
	reqSites.Host = "kthx.lolwtf.ca"
	reqSites.Header.Set("Cookie", "__Host-kthx_session=valid")
	reqSites.Header.Set("Tailscale-User-Name", "Untrusted")
	reqSites.Header.Set("X-Kthx-Person-Name", "Spoofed")
	respSites, err := http.DefaultClient.Do(reqSites)
	if err != nil {
		t.Fatal(err)
	}
	_ = respSites.Body.Close()
	if respSites.StatusCode != http.StatusOK {
		t.Fatalf("sites status = %d, want 200", respSites.StatusCode)
	}
	if kthxPath != "/api/internal/sites/demo/files" ||
		kthxHeaders.Get("X-Kthx-Proxy-Auth") != "Bearer kthx-tok" ||
		kthxHeaders.Get("X-Kthx-Owner-Login") != "alice@example.test" ||
		kthxHeaders.Get("X-Kthx-Person-Name") != "Alice Example" ||
		kthxHeaders.Get("X-Kthx-Role") != "admin" {
		t.Fatalf("unexpected kthx headers/path: %q %+v", kthxPath, kthxHeaders)
	}

	u := mustURL(t, proxy.URL)
	conn, err := net.Dial("tcp", u.Host)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = fmt.Fprintf(conn, "GET /talk HTTP/1.1\r\nHost: kthx.lolwtf.ca\r\nCookie: __Host-kthx_session=valid\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
	br := bufio.NewReader(conn)
	statusLine, err := br.ReadString('\n')
	_ = conn.Close()
	if err != nil || !strings.Contains(statusLine, "101 Switching Protocols") {
		t.Fatalf("control host ws status = %q err=%v", statusLine, err)
	}

	for _, host := range sessionHosts {
		if host != "kthx.lolwtf.ca" {
			t.Fatalf("session verification Host = %q, want kthx.lolwtf.ca", host)
		}
	}
	for _, auth := range sessionProxyAuth {
		if auth != "" {
			t.Fatalf("expected no X-Kthx-Proxy-Auth on session lookup, got %q", auth)
		}
	}
}

func TestTailnetAdminNameIsDisplayOnly(t *testing.T) {
	h := NewHandler(Config{
		People:         &stubPeople{reg: mustRegistry(t)},
		TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")},
	})
	for _, tc := range []struct{ raw, want string }{
		{"Alice Example", "Alice Example"},
		{"=?utf-8?q?Alice=0D=0AInjected?=", "Alice"},
		{"", "Alice"},
	} {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.RemoteAddr = "127.0.0.1:1234"
		r.Header.Set("Tailscale-User-Login", "alice@example.test")
		r.Header.Set("Tailscale-User-Name", tc.raw)
		c, _, _ := h.authenticateTailnet(r)
		if c == nil || c.person.ID != "alice" || c.person.Name != tc.want || c.role != "admin" {
			t.Fatalf("unexpected identity: %+v", c)
		}
	}
}

func TestControlSessionUsesTheBoundLoginNotTheFirstAdmin(t *testing.T) {
	reg, err := people.Parse([]byte(`{"people":[
		{"id":"first","name":"First","logins":["first@example.test"],"admin":true},
		{"id":"owner","name":"Owner","logins":["owner@example.test"],"admin":true},
		{"id":"member","name":"Member","logins":["member@example.test"],"admin":false}
	]}`))
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		login  string
		id     string
		status int
	}{
		{"owner@example.test", "owner", 0},
		{"", "", http.StatusForbidden},
		{"unknown@example.test", "", http.StatusForbidden},
		{"member@example.test", "", http.StatusForbidden},
	} {
		t.Run(tc.login, func(t *testing.T) {
			engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = fmt.Fprintf(w, `{"ok":true,"value":{"principal":{"kind":"human","personLogin":%q}}}`, tc.login)
			}))
			defer engine.Close()
			h := NewHandler(Config{
				EngineUpstream: mustURL(t, engine.URL),
				ControlHost:    "kthx.example.test",
				People:         &stubPeople{reg: reg},
			})
			req := httptest.NewRequest(http.MethodGet, "https://kthx.example.test/api/mate/me", nil)
			req.AddCookie(&http.Cookie{Name: "__Host-kthx_session", Value: "session"})
			c, status, msg := h.authenticateControlSession(req)
			if status != tc.status {
				t.Fatalf("status = %d (%s), want %d", status, msg, tc.status)
			}
			if tc.id != "" && (c == nil || c.person.ID != tc.id || c.login != tc.login) {
				t.Fatalf("caller = %+v, want %s (%s)", c, tc.id, tc.login)
			}
		})
	}
}

func TestControlHostRejectsMissingNullOrAgentSessions(t *testing.T) {
	mateCalled := false
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cookie := r.Header.Get("Cookie")
		if strings.Contains(cookie, "__Host-kthx_session=agent") {
			_, _ = w.Write([]byte(`{"ok":true,"value":{"principal":{"id":"usr_1","displayName":"Agent","kind":"agent"}}}`))
			return
		}
		_, _ = w.Write([]byte(`{"ok":true,"value":{"principal":null}}`))
	}))
	defer engine.Close()

	mate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mateCalled = true
	}))
	defer mate.Close()

	proxy := httptest.NewServer(newTestHandler(t, engine, mate, mate))
	defer proxy.Close()

	for _, cookie := range []string{"", "__Host-kthx_session=expired", "__Host-kthx_session=agent"} {
		req, _ := http.NewRequest(http.MethodGet, proxy.URL+"/api/mate/me", nil)
		req.Host = "kthx.lolwtf.ca"
		if cookie != "" {
			req.Header.Set("Cookie", cookie)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("cookie=%q status = %d, want 403", cookie, resp.StatusCode)
		}
	}
	if mateCalled {
		t.Fatal("mate upstream should not be called for unauthenticated control host requests")
	}
}

func TestUnsignedConnectorReturnDropsQueryBeforeSignIn(t *testing.T) {
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/auth/session" || r.URL.RawQuery != "" {
			t.Error("unexpected upstream request")
		}
		_, _ = w.Write([]byte(`{"ok":true,"value":{"principal":null}}`))
	}))
	defer engine.Close()
	h := newTestHandler(t, engine, engine, engine)
	const callback = "https://kthx.lolwtf.ca/api/mate/admin/connectors/elevenlabs/callback?code=dummy&state=nonce"
	for _, tc := range []struct {
		method, accept, cookie string
		status                 int
	}{
		{"GET", "text/html,application/xhtml+xml", "", http.StatusSeeOther},
		{"GET", "text/html", "__Host-kthx_session=expired", http.StatusSeeOther},
		{"GET", "application/json", "", http.StatusForbidden},
		{"POST", "text/html", "", http.StatusForbidden},
	} {
		r := httptest.NewRequest(tc.method, callback, nil)
		r.Header.Set("Accept", tc.accept)
		r.Header.Set("Cookie", tc.cookie)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Fatalf("%s %s: status %d, want %d", tc.method, tc.accept, w.Code, tc.status)
		}
		if tc.status == http.StatusSeeOther && (w.Header().Get("Location") != "/#/settings/mate/connections/elevenlabs" ||
			w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" || w.Body.Len() != 0) {
			t.Fatal("expected a clean, non-cacheable sign-in redirect")
		}
	}
}

func TestKthxPassthroughPathsRouteToKthxAndStripTailnetLogin(t *testing.T) {
	var kthxCalls []struct {
		path  string
		host  string
		login string
		auth  string
	}
	var enginePaths []string

	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		enginePaths = append(enginePaths, r.URL.Path)
		_, _ = w.Write([]byte("engine-ok"))
	}))
	defer engine.Close()

	kthx := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		kthxCalls = append(kthxCalls, struct {
			path  string
			host  string
			login string
			auth  string
		}{
			path:  r.URL.Path,
			host:  r.Host,
			login: r.Header.Get("Tailscale-User-Login"),
			auth:  r.Header.Get("Authorization"),
		})
		_, _ = w.Write([]byte("kthx-ok"))
	}))
	defer kthx.Close()

	proxy := httptest.NewServer(newTestHandler(t, engine, engine, kthx))
	defer proxy.Close()

	req1, _ := http.NewRequest(http.MethodGet, proxy.URL+"/api/cli/sites", nil)
	req1.Host = "kthx.lolwtf.ca"
	req1.Header.Set("Authorization", "Bearer kthx_st_test")
	req1.Header.Set("Tailscale-User-Login", "spoof@example.test")
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp1.Body.Close()

	req2, _ := http.NewRequest(http.MethodGet, proxy.URL+"/sdk.js", nil)
	req2.Host = "kthx.tailnet.test"
	req2.Header.Set("Tailscale-User-Login", "alice@example.test")
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp2.Body.Close()

	req3, _ := http.NewRequest(http.MethodGet, proxy.URL+"/api/commands/listApps", nil)
	req3.Host = "kthx.lolwtf.ca"
	resp3, err := http.DefaultClient.Do(req3)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp3.Body.Close()

	if len(kthxCalls) != 2 {
		t.Fatalf("kthxCalls=%d, want 2: %+v", len(kthxCalls), kthxCalls)
	}
	if kthxCalls[0].path != "/api/cli/sites" || kthxCalls[0].host != "kthx.lolwtf.ca" || kthxCalls[0].login != "" || kthxCalls[0].auth != "Bearer kthx_st_test" {
		t.Fatalf("unexpected first kthx call: %+v", kthxCalls[0])
	}
	if kthxCalls[1].path != "/sdk.js" || kthxCalls[1].host != "kthx.lolwtf.ca" || kthxCalls[1].login != "" {
		t.Fatalf("unexpected second kthx call: %+v", kthxCalls[1])
	}
	if len(enginePaths) != 1 || enginePaths[0] != "/api/commands/listApps" {
		t.Fatalf("unexpected enginePaths: %+v", enginePaths)
	}
}

func TestDeviceVoiceRoutesToDedicatedUpstreamWhenConfigured(t *testing.T) {
	mateCalled := false
	var got struct {
		path   string
		query  string
		host   string
		cookie string
		auth   string
	}

	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	}))
	defer engine.Close()

	mate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mateCalled = true
		_, _ = w.Write([]byte("mate"))
	}))
	defer mate.Close()

	deviceVoice := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got.path = r.URL.Path
		got.query = r.URL.RawQuery
		got.host = r.Host
		got.cookie = r.Header.Get("Cookie")
		got.auth = r.Header.Get("Authorization")
		hj, ok := w.(http.Hijacker)
		if !ok {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		conn, rw, err := hj.Hijack()
		if err != nil {
			return
		}
		defer conn.Close()
		_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
		_ = rw.Flush()
	}))
	defer deviceVoice.Close()

	dedicated := httptest.NewServer(NewHandler(Config{
		TailnetHost:         "kthx-folly.tailnet.test",
		ControlHost:         "kthx.lolwtf.ca",
		TrustedProxies:      []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")},
		EngineUpstream:      mustURL(t, engine.URL),
		MateUpstream:        mustURL(t, mate.URL),
		DeviceVoiceUpstream: mustURL(t, deviceVoice.URL),
		KthxUpstream:        mustURL(t, engine.URL),
		People:              &stubPeople{reg: mustRegistry(t)},
	}))
	defer dedicated.Close()

	u := mustURL(t, dedicated.URL)
	conn, err := net.Dial("tcp", u.Host)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	reqStr := "GET /talk/device?foo=bar HTTP/1.1\r\nHost: kthx.lolwtf.ca\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nCookie: secret=1\r\nAuthorization: Bearer tok\r\n\r\n"
	if _, err := io.WriteString(conn, reqStr); err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(conn)
	statusLine, err := br.ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(statusLine, "101") {
		t.Fatalf("status=%q, want 101", statusLine)
	}
	if mateCalled {
		t.Fatal("mate upstream should not be called when DEVICE_VOICE_UPSTREAM is set")
	}
	if got.path != "/talk/device" || got.query != "" || got.host != "kthx.lolwtf.ca" || got.cookie != "" || got.auth != "Bearer tok" {
		t.Fatalf("unexpected deviceVoice req: %+v", got)
	}

	fallbackCalled := false
	fallbackMate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fallbackCalled = r.URL.Path == "/talk/device"
		w.WriteHeader(http.StatusOK)
	}))
	defer fallbackMate.Close()

	fallback := httptest.NewServer(newTestHandler(t, engine, fallbackMate, engine))
	defer fallback.Close()

	reqFB, _ := http.NewRequest(http.MethodGet, fallback.URL+"/talk/device", nil)
	reqFB.Host = "kthx.lolwtf.ca"
	reqFB.Header.Set("Connection", "Upgrade")
	reqFB.Header.Set("Upgrade", "websocket")
	respFB, err := http.DefaultClient.Do(reqFB)
	if err != nil {
		t.Fatal(err)
	}
	_ = respFB.Body.Close()
	if !fallbackCalled {
		t.Fatal("expected /talk/device to fall back to MateUpstream when DEVICE_VOICE_UPSTREAM is unset")
	}
}

func TestChatStopsWaitingForMissingHeaders(t *testing.T) {
	mate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer mate.Close()
	h := newTestHandler(t, mate, mate, mate)
	transport := h.chatProxy.Transport.(*http.Transport)
	if transport.ResponseHeaderTimeout <= 0 || transport.IdleConnTimeout >= time.Minute {
		t.Fatal("chat needs a header deadline and an idle pool shorter than the upstream lifetime")
	}
	transport.ResponseHeaderTimeout = 50 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "https://kthx.tailnet.test/api/mate/threads/t1/messages", nil)
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Tailscale-User-Login", "alice@example.test")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadGateway || ctx.Err() != nil {
		t.Fatalf("expected a bounded upstream error, got %d (%v)", rec.Code, ctx.Err())
	}
}

func TestRadioFeedForwardsOnlyDeviceReads(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture" || r.Header.Get("X-Mate-Proxy-Auth") != "" || r.Header.Get("X-Mate-Person") != "" || r.Header.Get("Cookie") != "" || r.Header.Get("Upgrade") != "" {
			t.Error("unexpected device credentials")
		}
		_, _ = w.Write([]byte(r.URL.Path))
	}))
	defer upstream.Close()
	h := newTestHandler(t, upstream, upstream, upstream)
	blob := "blobs/" + strings.Repeat("a", 64)
	for _, tc := range []struct {
		method, key, auth string
		want              int
	}{
		{"GET", "manifest.json", "Bearer fixture", 200}, {"GET", blob, "Bearer fixture", 200},
		{"POST", "manifest.json", "Bearer fixture", 404}, {"GET", "manifest.json", "", 404}, {"GET", "manifest.json?q", "Bearer fixture", 404},
		{"GET", "blobs/xyz", "Bearer fixture", 404}, {"GET", "../internal/people", "Bearer fixture", 404}, {"GET", "%6danifest.json", "Bearer fixture", 404},
	} {
		req := httptest.NewRequest(tc.method, "https://kthx.lolwtf.ca/api/mate/radio-folly/"+tc.key, nil)
		req.Header.Set("Authorization", tc.auth)
		req.Header.Set("Cookie", "foo=bar")
		req.Header.Set("X-Mate-Person", "spoof")
		req.Header.Set("Upgrade", "websocket")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != tc.want || (w.Code == 200 && w.Body.String() != "/api/radio-folly/"+tc.key) {
			t.Errorf("%s %s: %d", tc.method, tc.key, w.Code)
		}
	}
}
