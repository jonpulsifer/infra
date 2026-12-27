package console

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	jose "github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
	"golang.org/x/oauth2"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/people"
	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/tokens"
)

type crewRegistry struct {
	id    string
	admin bool
}

func (reg *crewRegistry) LookupCrew(_ context.Context, login, expected string) (people.Person, bool, bool) {
	if login != "member@example.test" || (expected != "" && expected != reg.id) {
		return people.Person{}, false, false
	}
	return people.Person{ID: reg.id, Name: "Member"}, reg.admin, true
}

func TestCrewOIDCFlow(t *testing.T) {
	const host = "crew.example.test"
	const redirect = "https://" + host + crewCallback
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	wrongKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	var authorize, variant atomic.Value
	var exchanges atomic.Int64
	idp := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		issuer := "https://" + r.Host
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			_ = json.NewEncoder(w).Encode(map[string]any{"issuer": issuer, "authorization_endpoint": issuer + "/authorize", "token_endpoint": issuer + "/token", "jwks_uri": issuer + "/jwks", "id_token_signing_alg_values_supported": []string{"RS256"}})
		case "/jwks":
			_ = json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "tsidp", Algorithm: "RS256", Use: "sig"}}})
		case "/token":
			exchanges.Add(1)
			q := authorize.Load().(url.Values)
			if r.Method != http.MethodPost || r.FormValue("client_id") != "crew" || r.FormValue("client_secret") != "test-secret" || r.FormValue("grant_type") != "authorization_code" || r.FormValue("redirect_uri") != redirect || r.FormValue("code") != "server-code" || oauth2.S256ChallengeFromVerifier(r.FormValue("code_verifier")) != q.Get("code_challenge") {
				t.Error("invalid OAuth token exchange")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			claims := map[string]any{"iss": issuer, "sub": "userid:123", "aud": []string{"crew"}, "exp": time.Now().Add(time.Minute).Unix(), "nonce": q.Get("nonce"), "email": "member@example.test"}
			signingKey := key
			switch variant.Load() {
			case "subject":
				claims["sub"] = "userid:124"
			case "nonce":
				claims["nonce"] = "other"
			case "issuer":
				claims["iss"] = "https://other.example.test"
			case "audience":
				claims["aud"] = []string{"other"}
			case "multi-audience":
				claims["aud"] = []string{"crew", "other"}
			case "expiry":
				claims["exp"] = time.Now().Add(-time.Minute).Unix()
			case "signature":
				signingKey = wrongKey
			case "unknown":
				claims["email"] = "other@example.test"
			case "email":
				delete(claims, "email")
			}
			signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: signingKey}, (&jose.SignerOptions{}).WithHeader("kid", "tsidp"))
			if err != nil {
				t.Error(err)
				return
			}
			raw, err := jwt.Signed(signer).Claims(claims).Serialize()
			if err != nil {
				t.Error(err)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"token_type": "Bearer", "access_token": "not-a-session", "id_token": raw})
		default:
			http.NotFound(w, r)
		}
	}))
	defer idp.Close()
	issuer := idp.URL
	reg := &crewRegistry{id: "existing-person-id"}
	var mu sync.Mutex
	var current string
	sessions := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		var cmd sessionCommand
		if r.URL.Path != "/api/internal/crew-session" || r.Method != "POST" || r.Header.Get("X-Mate-Proxy-Auth") != "Bearer mate-tok" || json.NewDecoder(r.Body).Decode(&cmd) != nil || cmd.Host != host || cmd.Issuer != issuer || cmd.Client != "crew" || len(cmd.Digest) != 64 {
			t.Error("invalid internal session request")
			w.WriteHeader(400)
			return
		}
		switch cmd.Action {
		case "create":
			if cmd.Subject != "userid:123" || cmd.PersonID != "existing-person-id" || cmd.Login != "member@example.test" {
				w.WriteHeader(403)
				return
			}
			current = cmd.Digest
			_ = json.NewEncoder(w).Encode(sessionResult{Created: true})
		case "resolve":
			if current != cmd.Digest {
				w.WriteHeader(403)
				return
			}
			_ = json.NewEncoder(w).Encode(sessionResult{Login: "member@example.test", ID: "existing-person-id", Role: "admin"})
		case "revoke":
			if current == cmd.Digest {
				current = ""
			}
			_ = json.NewEncoder(w).Encode(sessionResult{Revoked: true})
		default:
			w.WriteHeader(400)
		}
	}))
	defer sessions.Close()
	cfg := CrewConfig{Host: host, Issuer: issuer, ClientID: "crew", ClientSecret: "test-secret", Mate: mustURL(t, sessions.URL), MateToken: tokens.StaticSource("mate-tok"), People: reg, Client: idp.Client()}
	var seenPath atomic.Value
	var seen atomic.Value
	seen.Store(http.Header{})
	forwarded := func(name string) string { return seen.Load().(http.Header).Get(name) }
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPath.Store(r.URL.RequestURI())
		seen.Store(r.Header.Clone())
		http.SetCookie(w, &http.Cookie{Name: "upstream-cookie", Value: "not-for-crew"})
		_, _ = io.WriteString(w, "upstream")
	}))
	defer upstream.Close()
	newReplica := func() *Handler {
		crew, err := NewCrewAuth(cfg)
		if err != nil {
			t.Fatal(err)
		}
		h := newTestHandler(t, upstream, upstream, upstream)
		return NewHandler(func() Config { c := h.cfg; c.CrewHost, c.Crew = host, crew; return c }())
	}
	request := func(h *Handler, method, requestHost, p string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "https://"+requestHost+p, nil)
		for _, ck := range cookies {
			r.AddCookie(ck)
		}
		r.Header.Set("Tailscale-User-Login", "alice@example.test")
		r.Header.Set("X-Kthx-Role", "admin")
		r.Header.Set("X-Kthx-Crew-Session", "1")
		r.Header.Set("X-Mate-Crew-Role", "admin")
		r.Header.Set("Authorization", "Bearer passkey-is-not-crew")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	one, two := newReplica(), newReplica()
	checkCookie := func(ck *http.Cookie, name string) {
		t.Helper()
		if ck.Name != name || !ck.Secure || !ck.HttpOnly || ck.SameSite != http.SameSiteLaxMode || ck.Path != "/" || ck.Domain != "" || ck.MaxAge <= 0 {
			t.Errorf("wrong %s cookie attributes", name)
		}
	}
	begin := func() (url.Values, *http.Cookie) {
		t.Helper()
		w := request(one, "GET", host, crewLogin+"?next=https://untrusted.example.test")
		if w.Code != 303 || len(w.Result().Cookies()) != 1 {
			t.Fatalf("start returned %d", w.Code)
		}
		redirectTo := mustURL(t, w.Header().Get("Location"))
		q := redirectTo.Query()
		if !strings.HasPrefix(redirectTo.String(), issuer+"/authorize?") || q.Get("redirect_uri") != redirect || q.Get("response_type") != "code" || q.Get("scope") != "openid email" || q.Get("state") == "" || q.Get("nonce") == "" || q.Get("code_challenge") == "" || q.Get("code_challenge_method") != "S256" {
			t.Fatal("wrong authorize redirect")
		}
		ck := w.Result().Cookies()[0]
		checkCookie(ck, crewFlow)
		authorize.Store(q)
		return q, ck
	}
	q, flow := begin()
	for _, wrong := range []string{"state=wrong", "state=" + q.Get("state") + "&state=duplicate"} {
		if w := request(two, "GET", host, crewCallback+"?code=server-code&"+wrong, flow); w.Code != 403 || exchanges.Load() != 0 {
			t.Fatalf("state check returned %d; exchanges %d", w.Code, exchanges.Load())
		}
	}
	if w := request(two, "GET", "kthx.lolwtf.ca", crewCallback+"?state="+q.Get("state")+"&code=server-code", flow); w.Code != 404 || exchanges.Load() != 0 {
		t.Fatalf("foreign callback returned %d; exchanges %d", w.Code, exchanges.Load())
	}
	for _, v := range []string{"subject", "nonce", "issuer", "audience", "multi-audience", "expiry", "signature", "unknown", "email"} {
		t.Run(v, func(t *testing.T) {
			variant.Store(v)
			q, flow := begin()
			w := request(two, "GET", host, crewCallback+"?state="+q.Get("state")+"&code=server-code", flow)
			if w.Code != 403 || len(w.Result().Cookies()) != 1 || w.Result().Cookies()[0].MaxAge != -1 {
				t.Fatalf("callback returned %d or did not clear the flow", w.Code)
			}
		})
	}
	variant.Store("")
	const thread = "/mate/93b23e71-1301-4491-81a2-26b035af7115"
	for _, target := range []string{thread, "/mate/sessions", "/mate/automations", "/mate"} {
		r := httptest.NewRequest("GET", "https://"+host+target+"?ask=private&next=https://untrusted.example.test", nil)
		r.Header.Set("Accept", "text/html")
		r.Header.Set("Sec-Fetch-Mode", "navigate")
		start := httptest.NewRecorder()
		one.ServeHTTP(start, r)
		location := start.Header().Get("Location")
		if start.Code != 303 || !strings.HasPrefix(location, issuer+"/authorize?") || strings.Contains(location, "private") || strings.Contains(location, "93b23e71") || len(start.Result().Cookies()) != 1 {
			t.Fatal("unexpected deep link sign-in")
		}
		auth := mustURL(t, location).Query()
		authorize.Store(auth)
		finish := request(two, "GET", host, crewCallback+"?code=server-code&state="+auth.Get("state"), start.Result().Cookies()[0])
		if finish.Code != 303 || finish.Header().Get("Location") != target {
			t.Errorf("did not return to %s", target)
		}
	}
	q, flow = begin()
	w := request(two, "GET", host, crewCallback+"?state="+q.Get("state")+"&code=server-code", flow)
	if w.Code != 303 || w.Header().Get("Location") != "/" || len(w.Result().Cookies()) != 2 {
		t.Fatalf("callback returned %d", w.Code)
	}
	session := w.Result().Cookies()[1]
	checkCookie(session, crewSession)
	if session.MaxAge != 24*60*60 {
		t.Fatalf("Crew session max age = %d seconds", session.MaxAge)
	}
	legacy := &http.Cookie{Name: "__Host-kthx_session", Value: "legacy"}
	if w := request(two, "GET", host, "/", legacy); w.Code != 401 {
		t.Fatalf("legacy cookie authenticated Crew: %d", w.Code)
	}
	if w := request(one, "GET", host, "/internal/auth/session", session, legacy); w.Code != 200 || forwarded("X-Kthx-Crew-Session") != "1" || forwarded("X-Kthx-Person-Id") != reg.id || forwarded("X-Kthx-Role") != "member" || forwarded("Cookie") != "" || forwarded("Authorization") != "" || w.Header().Get("Set-Cookie") != "" {
		t.Fatalf("member session not isolated: %d", w.Code)
	}
	if w := request(one, "GET", host, "/api/mate/me", session); w.Code != 200 || forwarded("X-Mate-Person") != reg.id || forwarded("X-Mate-Crew-Role") != "member" {
		t.Fatalf("Mate identity not bound: %d", w.Code)
	}
	if w := request(one, "GET", "kthx.lolwtf.ca", "/", session, legacy); w.Code != 200 || forwarded("X-Kthx-Crew-Session") != "" || forwarded("X-Kthx-Person-Id") != "" || forwarded("Cookie") != "__Host-kthx_session=legacy" {
		t.Fatalf("Crew credential leaked into control host: %d", w.Code)
	}
	if w := request(one, "GET", host+":443", "/", session); w.Code != 404 {
		t.Fatalf("noncanonical Crew host returned %d", w.Code)
	}
	if w := request(one, "POST", host, "/internal/auth/signout", session); w.Code != 403 {
		t.Fatalf("originless signout returned %d", w.Code)
	}
	reg.admin = true
	if w := request(one, "GET", host, "/", session); w.Code != 200 || forwarded("X-Kthx-Role") != "admin" {
		t.Fatalf("session did not pick up explicit Crew grant: %d", w.Code)
	}
	reg.admin = false
	if w := request(one, "GET", host, "/", session); w.Code != 200 || forwarded("X-Kthx-Role") != "member" {
		t.Fatalf("session retained stale Crew grant: %d", w.Code)
	}
	reg.id = "reassigned-person"
	if w := request(one, "GET", host, "/", session); w.Code != 401 {
		t.Fatalf("session followed reassigned login: %d", w.Code)
	}
	reg.id = "existing-person-id"
	for _, p := range []string{"/internal/auth/enrol", "/api/mate/internal/crew-session", "/rex", "/member-view/other/", "/api/kthx-grants"} {
		if w := request(one, "GET", host, p, session); w.Code != 404 {
			t.Fatalf("unexpected %s status %d", p, w.Code)
		}
	}
	sites := newReplica()
	sites.cfg.CrewSites = true
	if w := request(sites, "POST", host, "/api/kthx-sites/demo/handoff", session); w.Code != 403 {
		t.Fatalf("originless handoff: %d", w.Code)
	}
	for _, p := range []string{"/api/sites", "/api/cli", "/api/kthx-sites/../other", "/api/kthx-sites/%2e%2e/other"} {
		if w := request(sites, "GET", host, p, session); w.Code != 404 {
			t.Fatalf("unexpected %s: %d", p, w.Code)
		}
	}
	for _, tc := range []struct{ method, path, target, role string }{
		{"GET", "/api/kthx-sites?scope=mine", "/api/internal/sites?scope=mine", "member"},
		{"GET", "/api/kthx-grants", "/api/internal/grants", "member"},
		{"POST", "/api/kthx-sites/demo/db/query", "/api/internal/sites/demo/db/query", "member"},
		{"POST", "/api/kthx-sites/demo/handoff", "/api/internal/sites/demo/handoff", "member"},
		{"DELETE", "/api/kthx-sites/demo/grants/user%2Btest%40example.test", "/api/internal/sites/demo/grants/user+test@example.test", "member"},
		{"GET", "/api/kthx-sites/demo/files", "/api/internal/sites/demo/files", "admin"},
	} {
		reg.admin = tc.role == "admin"
		r := httptest.NewRequest(tc.method, "https://"+host+tc.path, nil)
		r.AddCookie(session)
		r.AddCookie(legacy)
		r.Header.Set("Origin", "https://"+host)
		r.Header.Set("Authorization", "Bearer spoof")
		r.Header.Set("X-Kthx-Owner-Login", "spoof")
		r.Header.Set("Connection", "X-Kthx-Crew-Session, X-Kthx-Role")
		r.Header.Set("X-Kthx-Role", "admin")
		w := httptest.NewRecorder()
		sites.ServeHTTP(w, r)
		if w.Code != 200 || seenPath.Load() != tc.target || forwarded("X-Kthx-Role") != tc.role || forwarded("X-Kthx-Owner-Login") != "member@example.test" || forwarded("X-Kthx-Person-Id") != reg.id || forwarded("X-Kthx-Principal-Kind") != "human" || forwarded("X-Kthx-Crew-Session") != "1" || forwarded("X-Kthx-Proxy-Auth") != "Bearer kthx-tok" || forwarded("Cookie") != "" || forwarded("Authorization") != "" || w.Header().Get("Set-Cookie") != "" || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("sites isolation failed for %s: %d", tc.path, w.Code)
		}
	}
	reg.admin = false
	logout := httptest.NewRequest(http.MethodPost, "https://"+host+"/internal/auth/signout", nil)
	logout.Header.Set("Origin", "https://"+host)
	logout.AddCookie(session)
	out := httptest.NewRecorder()
	one.ServeHTTP(out, logout)
	cookies := out.Result().Cookies()
	if out.Code != 200 || len(cookies) != 2 || cookies[0].Name != crewSession || cookies[0].MaxAge != -1 || cookies[1].Name != crewFlow || cookies[1].MaxAge != -1 {
		t.Fatalf("signout did not clear only Crew cookies: %d", out.Code)
	}
	if w := request(two, "GET", host, "/", session); w.Code != 401 {
		t.Fatalf("revoked session accepted on other replica: %d", w.Code)
	}
	disabled := NewHandler(Config{CrewHost: host})
	if w := request(disabled, "GET", host, crewLogin); w.Code != 404 {
		t.Fatalf("disabled route returned %d", w.Code)
	}
}

func TestCrewReturnPath(t *testing.T) {
	for _, p := range []string{"/datastores", "/sites/demo", "/open-site/demo", "/apps/demo", "/settings/mate/general"} {
		if crewReturnPath(p) != p {
			t.Errorf("lost console path %q", p)
		}
	}
	for _, p := range []string{"", "https://untrusted.example.test", "//untrusted.example.test", `/mate/\evil`, "/mate/../api", "/mate/%2F", "/mate/id?ask=hello", "/api/mate/me", "/internal/auth/signout", "/mate/" + strings.Repeat("a", 129)} {
		if crewReturnPath(p) != "/" {
			t.Errorf("accepted %q", p)
		}
	}
}

func TestCrewGrantDeleteRejectsEncodedSeparators(t *testing.T) {
	for _, p := range []string{"demo%2Fgrants/user%40example.test", "demo/grants/user%2Fother%40example.test", "demo/grants/user%2540example.test"} {
		r := httptest.NewRequest(http.MethodDelete, "/api/kthx-sites/"+p, nil)
		if canonicalCrewGrantDelete(r) {
			t.Errorf("accepted %q", p)
		}
	}
}
