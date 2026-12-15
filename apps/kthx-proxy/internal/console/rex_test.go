package console

import (
	"bufio"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/people"
	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/tokens"
)

func mustRexRegistry(t *testing.T) *people.Registry {
	t.Helper()
	reg, err := people.Parse([]byte(`{
		"people": [
			{"id": "owner", "name": "Owner", "logins": ["owner@example.test"], "profile": "operator", "admin": true},
			{"id": "coadmin", "name": "CoAdmin", "logins": ["coadmin@example.test"], "profile": "operator", "admin": true},
			{"id": "member", "name": "Member", "logins": ["member@example.test"], "profile": "investigator", "admin": false}
		]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	return reg
}

func startRexUpstream(t *testing.T, useTLS bool, capture *http.Request) (*httptest.Server, *tls.Config) {
	t.Helper()
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*capture = *r.Clone(r.Context())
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
		_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: rex.control.v1\r\n\r\nrex-frame")
		_ = rw.Flush()
	})
	if !useTLS {
		srv := httptest.NewServer(handler)
		t.Cleanup(srv.Close)
		return srv, nil
	}
	srv := httptest.NewTLSServer(handler)
	t.Cleanup(srv.Close)
	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())
	return srv, &tls.Config{
		RootCAs:            pool,
		InsecureSkipVerify: true,
		MinVersion:         tls.VersionTLS12,
	}
}

func dialWSUpgrade(t *testing.T, proxyURL, path, host string, headers map[string]string) (string, string) {
	t.Helper()
	u := mustURL(t, proxyURL)
	conn, err := net.Dial("tcp", u.Host)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	var b strings.Builder
	fmt.Fprintf(&b, "GET %s HTTP/1.1\r\nHost: %s\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n", path, host)
	for k, v := range headers {
		fmt.Fprintf(&b, "%s: %s\r\n", k, v)
	}
	b.WriteString("\r\n")
	if _, err := io.WriteString(conn, b.String()); err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(conn)
	statusLine, err := br.ReadString('\n')
	if err != nil {
		t.Fatal(err)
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
	if !strings.Contains(statusLine, "101") {
		return statusLine, ""
	}
	buf := make([]byte, len("rex-frame"))
	if _, err := io.ReadFull(br, buf); err != nil {
		t.Fatal(err)
	}
	return statusLine, string(buf)
}

func TestResolveRexTargets(t *testing.T) {
	if got := ResolveRexTargets(RexConfig{}); got != nil {
		t.Fatalf("expected nil targets when RexHost is empty, got %+v", got)
	}
	targets := ResolveRexTargets(RexConfig{
		RexHost:     "rex.tail.test",
		TallboyHost: "tallboy-rex.tail.test",
		FleetHosts:  []string{"spore", "REX", "tallboy", "bad host!", "capsule", "spore"},
	})
	if len(targets) != 4 {
		t.Fatalf("len(targets) = %d, want 4: %+v", len(targets), targets)
	}
	if targets[0].ID != "rex" || !targets[0].TLS || targets[0].WSPath != "/api/mate/rex" {
		t.Fatalf("unexpected rex target: %+v", targets[0])
	}
	if targets[1].ID != "tallboy" || !targets[1].TLS || targets[1].Service != "tallboy-rex" {
		t.Fatalf("unexpected tallboy target: %+v", targets[1])
	}
	if targets[2].ID != "spore" || targets[2].TLS || targets[2].Port != 7298 || targets[2].Host != "spore.tail.test" {
		t.Fatalf("unexpected spore target: %+v", targets[2])
	}
	if targets[3].ID != "capsule" || targets[3].Service != "rex-capsule" {
		t.Fatalf("unexpected capsule target: %+v", targets[3])
	}
}

func TestLocalRexWSProxyRoutesTargetsAndStripsHeaders(t *testing.T) {
	var tlsReq, fleetReq http.Request
	var seenSNI string
	tlsSrv, baseTLS := startRexUpstream(t, true, &tlsReq)
	fleetSrv, _ := startRexUpstream(t, false, &fleetReq)

	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/auth/session" {
			_, _ = w.Write([]byte(`{"ok":true,"value":{"principal":{"kind":"human","personLogin":"owner@example.test"}}}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer engine.Close()

	mateCalled := false
	mate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mateCalled = true
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer mate.Close()

	h := NewHandler(Config{
		TailnetHost:    "kthx-folly.tail.test",
		ControlHost:    "kthx.lolwtf.ca",
		TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")},
		EngineUpstream: mustURL(t, engine.URL),
		MateUpstream:   mustURL(t, mate.URL),
		KthxUpstream:   mustURL(t, mate.URL),
		People:         &stubPeople{reg: mustRexRegistry(t)},
		EngineToken:    tokens.StaticSource("eng-tok"),
		MateToken:      tokens.StaticSource("mate-tok"),
		KthxToken:      tokens.StaticSource("kthx-tok"),
		Rex: RexConfig{
			RexHost:     "rex.tail.test",
			TallboyHost: "tallboy-rex.tail.test",
			FleetHosts:  []string{"spore"},
			OwnerLogins: []string{"owner@example.test"},
			UpstreamFor: func(target RexTarget) (*url.URL, string) {
				if target.TLS {
					u := mustURL(t, tlsSrv.URL)
					u.Path = "/api/control"
					return u, target.Host
				}
				u := mustURL(t, fleetSrv.URL)
				u.Path = "/api/control"
				return u, fmt.Sprintf("%s:%d", target.Host, target.Port)
			},
			TLSConfigFor: func(serverName string) *tls.Config {
				seenSNI = serverName
				cfg := baseTLS.Clone()
				cfg.ServerName = serverName
				return cfg
			},
		},
	})
	proxy := httptest.NewServer(h)
	defer proxy.Close()

	status, body := dialWSUpgrade(t, proxy.URL, "/api/mate/rex", "kthx-folly.tail.test", map[string]string{
		"Tailscale-User-Login":   "owner@example.test",
		"Origin":                 "https://kthx-folly.tail.test",
		"Cookie":                 "secret=1",
		"Sec-WebSocket-Protocol": RexProtocol,
	})
	if !strings.Contains(status, "101") || body != "rex-frame" {
		t.Fatalf("tailnet rex upgrade failed: status=%q body=%q", status, body)
	}
	if tlsReq.URL.Path != "/api/control" || tlsReq.Host != "rex.tail.test" || seenSNI != "rex.tail.test" {
		t.Fatalf("unexpected TLS upstream req: path=%q host=%q sni=%q", tlsReq.URL.Path, tlsReq.Host, seenSNI)
	}
	for _, hname := range []string{"Cookie", "Origin", "Tailscale-User-Login"} {
		if tlsReq.Header.Get(hname) != "" {
			t.Fatalf("expected %s stripped, got %q", hname, tlsReq.Header.Get(hname))
		}
	}
	if tlsReq.Header.Get("Sec-WebSocket-Protocol") != RexProtocol {
		t.Fatalf("protocol=%q, want %q", tlsReq.Header.Get("Sec-WebSocket-Protocol"), RexProtocol)
	}

	status, body = dialWSUpgrade(t, proxy.URL, "/api/mate/rex/tallboy", "kthx.lolwtf.ca", map[string]string{
		"Cookie":                 "__Host-kthx_session=valid",
		"Origin":                 "https://kthx.lolwtf.ca",
		"Sec-WebSocket-Protocol": RexProtocol,
	})
	if !strings.Contains(status, "101") || body != "rex-frame" {
		t.Fatalf("control tallboy upgrade failed: status=%q body=%q", status, body)
	}
	if tlsReq.Host != "tallboy-rex.tail.test" || seenSNI != "tallboy-rex.tail.test" {
		t.Fatalf("unexpected tallboy host=%q sni=%q", tlsReq.Host, seenSNI)
	}

	status, body = dialWSUpgrade(t, proxy.URL, "/api/mate/rex/spore", "kthx-folly.tail.test", map[string]string{
		"Tailscale-User-Login":   "owner@example.test",
		"Origin":                 "https://kthx-folly.tail.test",
		"Sec-WebSocket-Protocol": RexProtocol,
	})
	if !strings.Contains(status, "101") || body != "rex-frame" {
		t.Fatalf("fleet upgrade failed: status=%q body=%q", status, body)
	}
	if fleetReq.URL.Path != "/api/control" || fleetReq.Host != "spore.tail.test:7298" {
		t.Fatalf("unexpected fleet req: path=%q host=%q", fleetReq.URL.Path, fleetReq.Host)
	}
	if mateCalled {
		t.Fatal("mate upstream should not be called when local Rex handles request")
	}
}

func TestLocalRexWSAuthAndValidationGuards(t *testing.T) {
	dummy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("upstream should not be called on rejected request")
	}))
	defer dummy.Close()

	h := NewHandler(Config{
		TailnetHost:    "kthx-folly.tail.test",
		ControlHost:    "kthx.lolwtf.ca",
		TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")},
		EngineUpstream: mustURL(t, dummy.URL),
		MateUpstream:   mustURL(t, dummy.URL),
		KthxUpstream:   mustURL(t, dummy.URL),
		People:         &stubPeople{reg: mustRexRegistry(t)},
		Rex: RexConfig{
			RexHost:     "rex.tail.test",
			FleetHosts:  []string{"spore"},
			OwnerLogins: []string{"owner@example.test"},
		},
	})
	proxy := httptest.NewServer(h)
	defer proxy.Close()

	cases := []struct {
		name    string
		path    string
		host    string
		headers map[string]string
		want    int
	}{
		{
			name: "non-owner admin rejected",
			path: "/api/mate/rex",
			host: "kthx-folly.tail.test",
			headers: map[string]string{
				"Tailscale-User-Login":   "coadmin@example.test",
				"Sec-WebSocket-Protocol": RexProtocol,
			},
			want: http.StatusForbidden,
		},
		{
			name: "member rejected",
			path: "/api/mate/rex",
			host: "kthx-folly.tail.test",
			headers: map[string]string{
				"Tailscale-User-Login":   "member@example.test",
				"Sec-WebSocket-Protocol": RexProtocol,
			},
			want: http.StatusForbidden,
		},
		{
			name: "unknown target rejected",
			path: "/api/mate/rex/unknown",
			host: "kthx-folly.tail.test",
			headers: map[string]string{
				"Tailscale-User-Login":   "owner@example.test",
				"Sec-WebSocket-Protocol": RexProtocol,
			},
			want: http.StatusForbidden,
		},
		{
			name: "query string rejected",
			path: "/api/mate/rex?foo=bar",
			host: "kthx-folly.tail.test",
			headers: map[string]string{
				"Tailscale-User-Login":   "owner@example.test",
				"Sec-WebSocket-Protocol": RexProtocol,
			},
			want: http.StatusBadRequest,
		},
		{
			name: "loop header rejected",
			path: "/api/mate/rex",
			host: "kthx-folly.tail.test",
			headers: map[string]string{
				"Tailscale-User-Login":   "owner@example.test",
				"X-Kthx-Rex":             "1",
				"Sec-WebSocket-Protocol": RexProtocol,
			},
			want: http.StatusForbidden,
		},
		{
			name: "cross-origin WS rejected",
			path: "/api/mate/rex",
			host: "kthx-folly.tail.test",
			headers: map[string]string{
				"Tailscale-User-Login":   "owner@example.test",
				"Origin":                 "https://evil.example.test",
				"Sec-WebSocket-Protocol": RexProtocol,
			},
			want: http.StatusForbidden,
		},
		{
			name: "wrong subprotocol rejected",
			path: "/api/mate/rex",
			host: "kthx-folly.tail.test",
			headers: map[string]string{
				"Tailscale-User-Login":   "owner@example.test",
				"Sec-WebSocket-Protocol": "wrong",
			},
			want: http.StatusUpgradeRequired,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req, _ := http.NewRequest(http.MethodGet, proxy.URL+tc.path, nil)
			req.Host = tc.host
			req.Header.Set("Connection", "Upgrade")
			req.Header.Set("Upgrade", "websocket")
			for k, v := range tc.headers {
				req.Header.Set(k, v)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_ = resp.Body.Close()
			if resp.StatusCode != tc.want {
				t.Fatalf("status=%d, want %d", resp.StatusCode, tc.want)
			}
		})
	}
}

func TestRexFallbackWorksWhenOffsiteIsDownAndDisabledWhenUnconfigured(t *testing.T) {
	closed := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	closedURL := mustURL(t, closed.URL)
	closed.Close()

	h := NewHandler(Config{
		TailnetHost:    "kthx-folly.tail.test",
		ControlHost:    "kthx.lolwtf.ca",
		TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")},
		EngineUpstream: closedURL,
		MateUpstream:   closedURL,
		KthxUpstream:   closedURL,
		People:         &stubPeople{reg: mustRexRegistry(t)},
		Rex: RexConfig{
			RexHost:     "rex.tail.test",
			FleetHosts:  []string{"spore"},
			OwnerLogins: []string{"owner@example.test"},
		},
	})
	proxy := httptest.NewServer(h)
	defer proxy.Close()

	req, _ := http.NewRequest(http.MethodGet, proxy.URL+"/rex", nil)
	req.Host = "kthx-folly.tail.test"
	req.Header.Set("Tailscale-User-Login", "owner@example.test")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "rex.control.v1") {
		t.Fatalf("GET /rex status=%d", resp.StatusCode)
	}

	reqT, _ := http.NewRequest(http.MethodGet, proxy.URL+"/api/mate/rex-local/targets", nil)
	reqT.Host = "kthx-folly.tail.test"
	reqT.Header.Set("Tailscale-User-Login", "owner@example.test")
	respT, err := http.DefaultClient.Do(reqT)
	if err != nil {
		t.Fatal(err)
	}
	var payload struct {
		Targets []RexTarget `json:"targets"`
	}
	if err := json.NewDecoder(respT.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	_ = respT.Body.Close()
	if respT.StatusCode != http.StatusOK || len(payload.Targets) != 2 {
		t.Fatalf("targets status=%d targets=%+v", respT.StatusCode, payload.Targets)
	}

	reqDeny, _ := http.NewRequest(http.MethodGet, proxy.URL+"/rex", nil)
	reqDeny.Host = "kthx-folly.tail.test"
	reqDeny.Header.Set("Tailscale-User-Login", "coadmin@example.test")
	respDeny, err := http.DefaultClient.Do(reqDeny)
	if err != nil {
		t.Fatal(err)
	}
	_ = respDeny.Body.Close()
	if respDeny.StatusCode != http.StatusForbidden {
		t.Fatalf("non-owner /rex status=%d, want 403", respDeny.StatusCode)
	}

	mateHit := false
	mateSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mateHit = r.URL.Path == "/api/rex"
		_, _ = w.Write([]byte("proxied-to-mate"))
	}))
	defer mateSrv.Close()

	offsiteProxy := httptest.NewServer(NewHandler(Config{
		TailnetHost:    "kthx.tail.test",
		TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")},
		EngineUpstream: mustURL(t, mateSrv.URL),
		MateUpstream:   mustURL(t, mateSrv.URL),
		KthxUpstream:   mustURL(t, mateSrv.URL),
		People:         &stubPeople{reg: mustRexRegistry(t)},
		MateToken:      tokens.StaticSource("mate-tok"),
	}))
	defer offsiteProxy.Close()

	reqOff, _ := http.NewRequest(http.MethodGet, offsiteProxy.URL+"/api/mate/rex", nil)
	reqOff.Host = "kthx.tail.test"
	reqOff.Header.Set("Tailscale-User-Login", "owner@example.test")
	respOff, err := http.DefaultClient.Do(reqOff)
	if err != nil {
		t.Fatal(err)
	}
	_ = respOff.Body.Close()
	if !mateHit {
		t.Fatal("expected /api/mate/rex to proxy to mate when local Rex is disabled")
	}
}
