package console

import (
	"bytes"
	"context"
	"crypto/hkdf"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/gorilla/securecookie"
	"golang.org/x/oauth2"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/people"
	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/tokens"
)

const (
	crewPrefix     = "/__crew/"
	crewLogin      = crewPrefix + "login"
	crewCallback   = "/internal/auth/tailscale/callback"
	crewSession    = "__Host-crew_session"
	crewFlow       = "__Host-crew_oidc"
	crewFlowAge    = 5 * time.Minute
	crewSessionAge = 24 * time.Hour
)

type CrewPeople interface {
	LookupCrew(ctx context.Context, login, expectedID string) (people.Person, bool, bool)
}

type CrewConfig struct {
	Host, Issuer, ClientID, ClientSecret string
	Mate                                 *url.URL
	MateToken                            tokens.Source
	People                               CrewPeople
	Client                               *http.Client
}

type CrewAuth struct {
	cfg      CrewConfig
	flow     *securecookie.SecureCookie
	client   *http.Client
	mu       sync.RWMutex
	provider *oidc.Provider
}

type crewTransaction struct{ State, Nonce, Verifier, ReturnPath string }

var crewPagePath = regexp.MustCompile(`^/(mate|apps|sites|open-site|datastores|deploys|builds|functions|settings|agents|overview|terminal|targets|repos|storage|sources|artifacts|developer)(/[a-zA-Z0-9_-]{1,128}){0,3}$`)

func crewReturnPath(p string) string {
	if crewPagePath.MatchString(p) {
		return p
	}
	return "/"
}

type crewRequestKey struct{}

func NewCrewAuth(cfg CrewConfig) (*CrewAuth, error) {
	host, err := url.Parse("https://" + cfg.Host)
	issuer, issuerErr := url.Parse(cfg.Issuer)
	if err != nil || host.Hostname() != cfg.Host || !strings.Contains(cfg.Host, ".") ||
		strings.ToLower(cfg.Host) != cfg.Host || strings.HasSuffix(cfg.Host, ".") ||
		issuerErr != nil || !secureEndpoint(issuer) || issuer.RawQuery != "" || cfg.ClientID == "" || cfg.ClientSecret == "" ||
		cfg.Mate == nil || cfg.MateToken == nil || cfg.People == nil {
		return nil, errors.New("invalid Crew OIDC configuration")
	}
	client := &http.Client{}
	if cfg.Client != nil {
		*client = *cfg.Client
	}
	client.Timeout = 8 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	material, err := hkdf.Key(sha256.New, []byte(cfg.ClientSecret), nil, "crew/oidc/flow/v1", 64)
	if err != nil {
		return nil, err
	}
	flow := securecookie.New(material[:32], material[32:]).SetSerializer(securecookie.JSONEncoder{}).MaxAge(int(crewFlowAge.Seconds()))
	return &CrewAuth{cfg: cfg, flow: flow, client: client}, nil
}

func secureEndpoint(u *url.URL) bool {
	return u != nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == ""
}

func (c *CrewAuth) name(cookie string) string {
	return c.cfg.Host + ":" + c.cfg.Issuer + ":" + c.cfg.ClientID + ":" + cookie
}

func (c *CrewAuth) discover(ctx context.Context) (*oidc.Provider, *oauth2.Config, error) {
	c.mu.RLock()
	p := c.provider
	c.mu.RUnlock()
	if p == nil {
		var err error
		p, err = oidc.NewProvider(oidc.ClientContext(ctx, c.client), c.cfg.Issuer)
		if err != nil {
			return nil, nil, err
		}
		e := p.Endpoint()
		var metadata struct {
			JWKS string `json:"jwks_uri"`
		}
		if err := p.Claims(&metadata); err != nil {
			return nil, nil, err
		}
		issuer, _ := url.Parse(c.cfg.Issuer)
		for _, raw := range []string{e.AuthURL, e.TokenURL, metadata.JWKS} {
			u, err := url.Parse(raw)
			if err != nil || !secureEndpoint(u) || u.Host != issuer.Host {
				return nil, nil, errors.New("Crew issuer returned an invalid endpoint")
			}
		}
		c.mu.Lock()
		if c.provider == nil {
			c.provider = p
		}
		p = c.provider
		c.mu.Unlock()
	}
	endpoint := p.Endpoint()
	endpoint.AuthStyle = oauth2.AuthStyleInParams
	return p, &oauth2.Config{ClientID: c.cfg.ClientID, ClientSecret: c.cfg.ClientSecret, Endpoint: endpoint,
		RedirectURL: "https://" + c.cfg.Host + crewCallback, Scopes: []string{oidc.ScopeOpenID, "email"}}, nil
}

func crewCookie(w http.ResponseWriter, name, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: value, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: maxAge})
}

func (c *CrewAuth) start(w http.ResponseWriter, r *http.Request, returnPath string) {
	_, cfg, err := c.discover(r.Context())
	if err != nil {
		writeJSONError(w, http.StatusServiceUnavailable, "Crew sign-in unavailable")
		return
	}
	flow := crewTransaction{
		State: oauth2.GenerateVerifier(), Nonce: oauth2.GenerateVerifier(),
		Verifier: oauth2.GenerateVerifier(), ReturnPath: returnPath,
	}
	value, err := c.flow.Encode(c.name(crewFlow), flow)
	if err != nil {
		writeJSONError(w, http.StatusServiceUnavailable, "Crew sign-in unavailable")
		return
	}
	crewCookie(w, crewFlow, value, int(crewFlowAge.Seconds()))
	http.Redirect(w, r, cfg.AuthCodeURL(flow.State, oidc.Nonce(flow.Nonce), oauth2.S256ChallengeOption(flow.Verifier)), http.StatusSeeOther)
}

func (c *CrewAuth) complete(w http.ResponseWriter, r *http.Request) {
	crewCookie(w, crewFlow, "", -1)
	var flow crewTransaction
	cookie, err := r.Cookie(crewFlow)
	q := r.URL.Query()
	if err != nil || c.flow.Decode(c.name(crewFlow), cookie.Value, &flow) != nil ||
		len(q["state"]) != 1 || len(q["code"]) != 1 || q.Get("code") == "" || q.Has("error") ||
		subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(flow.State)) != 1 {
		writeJSONError(w, http.StatusForbidden, "Crew sign-in did not complete; start again")
		return
	}
	p, cfg, err := c.discover(r.Context())
	if err != nil {
		writeJSONError(w, http.StatusServiceUnavailable, "Crew sign-in unavailable")
		return
	}
	ctx := oidc.ClientContext(r.Context(), c.client)
	token, err := cfg.Exchange(ctx, q.Get("code"), oauth2.VerifierOption(flow.Verifier))
	if err != nil {
		writeJSONError(w, http.StatusForbidden, "Crew sign-in was refused")
		return
	}
	raw, _ := token.Extra("id_token").(string)
	id, err := p.Verifier(&oidc.Config{ClientID: c.cfg.ClientID, SupportedSigningAlgs: []string{oidc.RS256}}).Verify(ctx, raw)
	var claims struct {
		Email string `json:"email"`
	}
	if err != nil || id.Issuer != c.cfg.Issuer || len(id.Audience) != 1 || id.Subject == "" ||
		subtle.ConstantTimeCompare([]byte(id.Nonce), []byte(flow.Nonce)) != 1 || id.Claims(&claims) != nil ||
		!strings.Contains(claims.Email, "@") {
		writeJSONError(w, http.StatusForbidden, "Crew identity was refused")
		return
	}
	login := strings.ToLower(strings.TrimSpace(claims.Email))
	person, _, ok := c.cfg.People.LookupCrew(ctx, login, "")
	if !ok {
		writeJSONError(w, http.StatusForbidden, "Crew identity is not on the household list")
		return
	}
	value := oauth2.GenerateVerifier()
	result, status := c.session(ctx, value, sessionCommand{Action: "create", Subject: id.Subject, Login: login, PersonID: person.ID})
	if status != http.StatusOK || !result.Created {
		if status == http.StatusForbidden {
			writeJSONError(w, status, "Crew identity was refused")
		} else {
			writeJSONError(w, http.StatusServiceUnavailable, "Crew sign-in unavailable")
		}
		return
	}
	crewCookie(w, crewSession, value, int(crewSessionAge.Seconds()))
	http.Redirect(w, r, crewReturnPath(flow.ReturnPath), http.StatusSeeOther)
}

var crewGrantDelete = regexp.MustCompile(`^/api/kthx-sites/[a-z0-9-]+/grants/[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$`)

func canonicalCrewGrantDelete(r *http.Request) bool {
	if r.Method != http.MethodDelete || !crewGrantDelete.MatchString(r.URL.Path) {
		return false
	}
	prefix, subject, _ := strings.Cut(r.URL.Path, "/grants/")
	return r.URL.RawPath == prefix+"/grants/"+url.QueryEscape(subject)
}

func (c *CrewAuth) authenticate(w http.ResponseWriter, r *http.Request, sitesEnabled bool) *caller {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if !crewOriginAllowed(r) {
		writeJSONError(w, http.StatusForbidden, "cross-origin Crew request refused")
		return nil
	}
	p := r.URL.Path
	if (p != "/" && path.Clean(strings.TrimSuffix(p, "/")) != strings.TrimSuffix(p, "/")) || strings.ContainsAny(p, `\%`) || (r.URL.RawPath != "" && !(sitesEnabled && canonicalCrewGrantDelete(r))) {
		http.NotFound(w, r)
		return nil
	}
	switch p {
	case crewLogin, crewCallback:
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			w.WriteHeader(http.StatusMethodNotAllowed)
			return nil
		}
		if p == crewLogin {
			c.start(w, r, "/")
		} else {
			c.complete(w, r)
		}
		return nil
	case "/internal/auth/signout":
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			w.WriteHeader(http.StatusMethodNotAllowed)
			return nil
		}
		if cookie, err := r.Cookie(crewSession); err == nil {
			result, status := c.session(r.Context(), cookie.Value, sessionCommand{Action: "revoke"})
			if status != http.StatusOK || !result.Revoked {
				writeJSONError(w, http.StatusServiceUnavailable, "Crew sign-out unavailable; try again")
				return nil
			}
		}
		crewCookie(w, crewSession, "", -1)
		crewCookie(w, crewFlow, "", -1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "value": nil})
		return nil
	}
	if p == "/__crew" || strings.HasPrefix(p, crewPrefix) || p == "/member-view" || strings.HasPrefix(p, viewPrefix) ||
		p == "/rex" || strings.HasPrefix(p, "/rex/") || strings.HasPrefix(p, "/api/mate/rex-local/") ||
		(strings.HasPrefix(p, "/internal/auth/") && p != "/internal/auth/session") ||
		isKthxPassthroughPath(p) || p == "/cli" || strings.HasPrefix(p, "/cli/") ||
		(!sitesEnabled && isSitesAPI(p)) {
		http.NotFound(w, r)
		return nil
	}
	if cookie, err := r.Cookie(crewSession); err == nil {
		session, status := c.session(r.Context(), cookie.Value, sessionCommand{Action: "resolve"})
		if status == http.StatusServiceUnavailable {
			writeJSONError(w, status, "Crew sessions unavailable")
			return nil
		}
		if status == http.StatusOK && session.ID != "" && (session.Role == "member" || session.Role == "admin") {
			if person, admin, ok := c.cfg.People.LookupCrew(r.Context(), session.Login, session.ID); ok {
				role := "member"
				if admin && session.Role == "admin" {
					role = "admin"
				}
				return &caller{person: person, login: session.Login, role: role}
			}
		}
	}
	if r.Method == http.MethodGet && strings.Contains(r.Header.Get("Accept"), "text/html") && strings.EqualFold(r.Header.Get("Sec-Fetch-Mode"), "navigate") {
		if p == "/mate" {
			if thread := r.URL.Query().Get("t"); thread != "" {
				p = "/mate/" + thread
			}
		}
		if target := crewReturnPath(p); target != "/" {
			c.start(w, r, target)
		} else {
			http.Redirect(w, r, crewLogin, http.StatusSeeOther)
		}
	} else {
		writeJSONError(w, http.StatusUnauthorized, "sign in to Crew")
	}
	return nil
}

func crewOriginAllowed(r *http.Request) bool {
	if (r.Method == http.MethodGet || r.Method == http.MethodHead || r.Method == http.MethodOptions) && !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		return true
	}
	return strings.EqualFold(r.Header.Get("Origin"), "https://"+r.Host)
}

func stripCrewCookies(req *http.Request) {
	cookies := req.Cookies()
	if _, err := req.Cookie(crewSession); err != nil {
		if _, err := req.Cookie(crewFlow); err != nil {
			return
		}
	}
	req.Header.Del("Cookie")
	for _, cookie := range cookies {
		if cookie.Name != crewSession && cookie.Name != crewFlow {
			req.AddCookie(cookie)
		}
	}
}

func matchesCrewHost(expected, inbound string) bool {
	inbound = strings.TrimSpace(inbound)
	if host, _, err := net.SplitHostPort(inbound); err == nil {
		inbound = host
	}
	return expected != "" && strings.EqualFold(expected, strings.TrimRight(inbound, "."))
}

type sessionCommand struct {
	Action   string `json:"action"`
	Digest   string `json:"digest"`
	Host     string `json:"host"`
	Issuer   string `json:"issuer"`
	Client   string `json:"client"`
	Subject  string `json:"subject,omitempty"`
	Login    string `json:"login,omitempty"`
	PersonID string `json:"personId,omitempty"`
}

type sessionResult struct {
	Created, Revoked bool
	ID, Login, Role  string
}

func (c *CrewAuth) session(ctx context.Context, value string, cmd sessionCommand) (sessionResult, int) {
	var result sessionResult
	token, err := c.cfg.MateToken.Token()
	if err != nil || token == "" {
		return result, http.StatusServiceUnavailable
	}
	digest := sha256.Sum256([]byte(value))
	cmd.Digest = hex.EncodeToString(digest[:])
	cmd.Host, cmd.Issuer, cmd.Client = c.cfg.Host, c.cfg.Issuer, c.cfg.ClientID
	body, err := json.Marshal(cmd)
	if err != nil {
		return result, http.StatusServiceUnavailable
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.cfg.Mate.JoinPath("/api/internal/crew-session").String(), bytes.NewReader(body))
	if err != nil {
		return result, http.StatusServiceUnavailable
	}
	req.Header.Set("X-Mate-Proxy-Auth", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.client.Do(req)
	if err != nil {
		return result, http.StatusServiceUnavailable
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusForbidden {
		return result, http.StatusForbidden
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&result) != nil {
		return sessionResult{}, http.StatusServiceUnavailable
	}
	return result, http.StatusOK
}
