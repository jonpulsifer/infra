package console

import (
	"context"
	"encoding/json"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"path"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/people"
	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/tokens"
)

type PeopleLookup interface {
	Ready() bool
	Lookup(ctx context.Context, login string) (people.Person, bool, bool)
}

type Config struct {
	CrewSites           bool
	CrewHost            string
	Crew                *CrewAuth
	TailnetHost         string
	ControlHost         string
	TrustedProxies      []netip.Prefix
	EngineUpstream      *url.URL
	MateUpstream        *url.URL
	DeviceVoiceUpstream *url.URL
	KthxUpstream        *url.URL
	People              PeopleLookup
	EngineToken         tokens.Source
	MateToken           tokens.Source
	KthxToken           tokens.Source
	SessionClient       *http.Client
	Logger              *slog.Logger
	Rex                 RexConfig
}

type caller struct {
	person people.Person
	login  string
	role   string
}

var radioFeed = regexp.MustCompile(`^/api/mate/radio-folly/(manifest\.json|blobs/[0-9a-f]{64})$`)

var strippedInboundHeaders = []string{
	"X-Kthx-Internal-Site",
	"X-Mate-Proxy-Auth",
	"X-Mate-Crew-Role",
	"X-Mate-Member-View",
	"X-Mate-Person",
	"X-Mate-Person-Name",
	"X-Mate-Login",
	"X-Kthx-Crew-Session",
	"X-Kthx-Proxy-Auth",
	"X-Kthx-Owner-Login",
	"X-Kthx-Person-Id",
	"X-Kthx-Person-Name",
	"X-Kthx-Person-Login",
	"X-Kthx-Role",
	"X-Kthx-Principal-Kind",
	"X-Kthx-Created-By",
}

type Handler struct {
	cfg                  Config
	engineProxy          *httputil.ReverseProxy
	mateProxy            *httputil.ReverseProxy
	chatProxy            *httputil.ReverseProxy
	deviceVoiceProxy     *httputil.ReverseProxy
	kthxProxy            *httputil.ReverseProxy
	kthxPassthroughProxy *httputil.ReverseProxy
	cliProxy             *httputil.ReverseProxy
	tailnetHost          string
	controlHost          string
	sessionClient        *http.Client
	logger               *slog.Logger
	rexList              []RexTarget
	rexTargets           map[string]RexTarget
	rexOwners            map[string]struct{}
}

func NewHandler(cfg Config) *Handler {
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	sessionClient := cfg.SessionClient
	if sessionClient == nil {
		sessionClient = &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	h := &Handler{
		cfg:           cfg,
		tailnetHost:   strings.ToLower(strings.TrimSpace(cfg.TailnetHost)),
		controlHost:   strings.ToLower(strings.TrimSpace(cfg.ControlHost)),
		sessionClient: sessionClient,
		logger:        logger,
	}
	if cfg.EngineUpstream != nil {
		h.engineProxy = newProxy(cfg.EngineUpstream, true, logger)
	}
	if cfg.MateUpstream != nil {
		h.mateProxy = newProxy(cfg.MateUpstream, true, logger)
		h.chatProxy = newProxy(cfg.MateUpstream, true, logger)
		transport := http.DefaultTransport.(*http.Transport).Clone()
		transport.MaxIdleConnsPerHost = 16
		transport.IdleConnTimeout = 30 * time.Second
		transport.ResponseHeaderTimeout = 25 * time.Second
		h.chatProxy.Transport = transport
	}
	if cfg.DeviceVoiceUpstream != nil {
		h.deviceVoiceProxy = newProxy(cfg.DeviceVoiceUpstream, true, logger)
	} else {
		h.deviceVoiceProxy = h.mateProxy
	}
	if cfg.KthxUpstream != nil {
		h.kthxProxy = newProxy(cfg.KthxUpstream, false, logger)
		h.kthxPassthroughProxy = newProxy(cfg.KthxUpstream, true, logger)
		h.cliProxy = newProxy(cfg.KthxUpstream, false, logger)
	}
	rexList := ResolveRexTargets(cfg.Rex)
	if len(rexList) > 0 {
		h.rexList = rexList
		h.rexTargets = make(map[string]RexTarget, len(rexList))
		for _, target := range rexList {
			h.rexTargets[target.ID] = target
		}
		h.rexOwners = make(map[string]struct{}, len(cfg.Rex.OwnerLogins))
		for _, raw := range cfg.Rex.OwnerLogins {
			login := strings.ToLower(strings.TrimSpace(raw))
			if login != "" {
				h.rexOwners[login] = struct{}{}
			}
		}
	}
	return h
}

func newProxy(target *url.URL, preserveHost bool, logger *slog.Logger) *httputil.ReverseProxy {
	return &httputil.ReverseProxy{
		FlushInterval: -1,
		ModifyResponse: func(resp *http.Response) error {
			if resp.Request != nil && resp.Request.Context().Value(crewRequestKey{}) == true {
				resp.Header.Del("Set-Cookie")
				resp.Header.Set("Cache-Control", "no-store")
			}
			return guardMemberResponse(resp)
		},
		Rewrite: func(pr *httputil.ProxyRequest) {
			origHost := pr.In.Host
			pr.SetURL(target)
			pr.SetXForwarded()
			if preserveHost && origHost != "" {
				pr.Out.Host = origHost
			}
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			logger.Warn("upstream proxy error", "method", r.Method, "path", r.URL.Path, "error", err)
			writeJSONError(w, http.StatusBadGateway, "upstream unavailable")
		},
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/healthz":
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
		return
	case "/readyz":
		if (h.tailnetHost != "" || h.controlHost != "" || h.cfg.Crew != nil) && (h.cfg.People == nil || !h.cfg.People.Ready()) {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("not ready\n"))
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
		return
	}

	req := r.Clone(r.Context())
	for _, key := range strippedInboundHeaders {
		req.Header.Del(key)
	}

	if (h.isTailnetHost(req.Host) || h.isControlHost(req.Host)) && !consoleOriginAllowed(req) {
		writeJSONError(w, http.StatusForbidden, "cross-origin console request refused")
		return
	}

	var resolved *caller
	crew := !h.isTailnetHost(req.Host) && !h.isControlHost(req.Host) &&
		matchesCrewHost(h.cfg.CrewHost, req.Host)
	if crew {
		if h.cfg.Crew == nil || !strings.EqualFold(req.Host, h.cfg.Crew.cfg.Host) {
			http.NotFound(w, req)
			return
		}
		resolved = h.cfg.Crew.authenticate(w, req, h.cfg.CrewSites && h.kthxProxy != nil && h.cfg.KthxToken != nil)
		if resolved == nil {
			return
		}
		req = req.WithContext(context.WithValue(req.Context(), crewRequestKey{}, true))
		req.Header.Del("Cookie")
		req.Header.Del("Authorization")
	} else {
		if strings.HasPrefix(path.Clean(req.URL.Path), crewPrefix) || path.Clean(req.URL.Path) == "/__crew" || path.Clean(req.URL.Path) == crewCallback {
			http.NotFound(w, req)
			return
		}
		stripCrewCookies(req)
	}
	if h.isTailnetHost(req.Host) {
		c, status, msg := h.authenticateTailnet(req)
		if msg != "" {
			writeJSONError(w, status, msg)
			return
		}
		resolved = c
	}

	req.Header.Del("Tailscale-User-Login")
	req.Header.Del("Tailscale-User-Name")
	if crew {
		req.Header.Del("Tailscale-User-Profile-Pic")
	}
	if strings.HasPrefix(req.URL.Path, viewPrefix) {
		w.Header().Set("Cache-Control", "no-store")
		if resolved == nil && h.isControlHost(req.Host) {
			c, status, msg := h.authenticateControlSession(req)
			if msg != "" {
				writeJSONError(w, status, msg)
				return
			}
			resolved = c
		}
		view := h.memberView(req, resolved)
		if view == nil {
			writeJSONError(w, http.StatusForbidden, "Member view unavailable. Stop impersonating and try again.")
			return
		}
		defer view.cancel()
		req, resolved = view.request, view.target
	}
	requestPath := req.URL.Path
	switch {
	case h.isControlHost(req.Host) && strings.HasPrefix(requestPath, "/api/mate/radio-folly/"):
		if h.mateProxy == nil || !radioFeed.MatchString(requestPath) || req.URL.RawPath != "" || req.URL.RawQuery != "" ||
			req.Method != http.MethodGet || req.ContentLength != 0 ||
			len(req.Header.Values("Authorization")) != 1 || !strings.HasPrefix(req.Header.Get("Authorization"), "Bearer ") {
			http.NotFound(w, req)
			return
		}
		req.URL.Path = "/api" + strings.TrimPrefix(requestPath, "/api/mate")
		req.Header = http.Header{"Authorization": {req.Header.Get("Authorization")}}
		h.mateProxy.ServeHTTP(w, req)
		return
	case requestPath == "/talk/device" && h.isControlHost(req.Host):
		if h.deviceVoiceProxy == nil {
			writeJSONError(w, http.StatusServiceUnavailable, "mate upstream not configured")
			return
		}
		if req.Method != http.MethodGet || !strings.EqualFold(req.Header.Get("Upgrade"), "websocket") {
			writeJSONError(w, http.StatusUpgradeRequired, "a device call needs a WebSocket upgrade")
			return
		}
		req.URL.RawPath = ""
		req.URL.RawQuery = ""
		req.Header.Del("Cookie")
		h.deviceVoiceProxy.ServeHTTP(w, req)
		return

	case h.hasLocalRex() && (requestPath == "/rex" || requestPath == "/api/mate/rex-local/targets"):
		if resolved == nil && h.isControlHost(req.Host) {
			c, status, msg := h.authenticateControlSession(req)
			if msg != "" {
				writeJSONError(w, status, msg)
				return
			}
			resolved = c
		}
		if requestPath == "/rex" {
			h.handleRexFallbackPage(w, resolved)
		} else {
			h.handleRexTargets(w, resolved)
		}
		return

	case h.hasLocalRex() && isRexWSRequest(requestPath):
		targetID, _ := parseRexTargetID(requestPath)
		if resolved == nil && h.isControlHost(req.Host) {
			c, status, msg := h.authenticateControlSession(req)
			if msg != "" {
				writeJSONError(w, status, msg)
				return
			}
			resolved = c
		}
		h.handleRexWS(w, req, resolved, targetID)
		return

	case requestPath == "/talk" || requestPath == "/api/mate" || strings.HasPrefix(requestPath, "/api/mate/"):
		if h.mateProxy == nil {
			writeJSONError(w, http.StatusServiceUnavailable, "mate upstream not configured")
			return
		}
		if resolved == nil && h.isControlHost(req.Host) {
			c, status, msg := h.authenticateControlSession(req)
			if msg != "" {
				if status == http.StatusForbidden && req.Method == http.MethodGet &&
					requestPath == "/api/mate/admin/connectors/elevenlabs/callback" && strings.Contains(req.Header.Get("Accept"), "text/html") {
					w.Header().Set("Cache-Control", "no-store")
					w.Header().Set("Referrer-Policy", "no-referrer")
					w.Header().Set("Location", "/settings/mate/connections/elevenlabs")
					w.WriteHeader(http.StatusSeeOther)
					return
				}
				writeJSONError(w, status, msg)
				return
			}
			resolved = c
		}
		if resolved == nil {
			writeJSONError(w, http.StatusForbidden, "household tailnet sign-in required")
			return
		}
		tok, err := h.tokenFor(h.cfg.MateToken)
		if err != nil {
			h.logger.Error("failed reading mate token", "error", err)
			writeJSONError(w, http.StatusBadGateway, "proxy credential unavailable")
			return
		}
		if requestPath == "/api/mate" {
			req.URL.Path = "/api"
		} else if strings.HasPrefix(requestPath, "/api/mate/") {
			req.URL.Path = "/api/" + strings.TrimPrefix(requestPath, "/api/mate/")
		}
		canonical := path.Clean(strings.ReplaceAll(req.URL.Path, "\\", "/"))
		if canonical == "/api/internal" || strings.HasPrefix(canonical, "/api/internal/") {
			writeJSONError(w, http.StatusNotFound, "unknown route")
			return
		}
		req.URL.RawPath = ""
		req.Header.Set("X-Mate-Proxy-Auth", "Bearer "+tok)
		req.Header.Set("X-Mate-Person", resolved.person.ID)
		req.Header.Set("X-Mate-Person-Name", resolved.person.Name)
		req.Header.Set("X-Mate-Login", resolved.login)
		if crew {
			req.Header.Set("X-Mate-Crew-Role", resolved.role)
		}
		if canonical == "/api/threads" || (strings.HasPrefix(canonical, "/api/threads/") &&
			(strings.HasSuffix(canonical, "/messages") || strings.HasSuffix(canonical, "/events"))) {
			h.chatProxy.ServeHTTP(w, req)
			return
		}
		h.mateProxy.ServeHTTP(w, req)
		return

	case isSitesAPI(requestPath):
		// Sites use HTTP only. Do not let Connection nominate trusted headers
		// for removal by ReverseProxy.
		if crew {
			req.Header.Del("Connection")
			req.Header.Del("Upgrade")
		}
		if h.kthxProxy == nil {
			writeJSONError(w, http.StatusServiceUnavailable, "kthx upstream not configured")
			return
		}
		if resolved == nil && h.isControlHost(req.Host) {
			c, status, msg := h.authenticateControlSession(req)
			if msg != "" {
				writeJSONError(w, status, msg)
				return
			}
			resolved = c
		}
		if resolved == nil {
			writeJSONError(w, http.StatusForbidden, "household tailnet sign-in required")
			return
		}
		tok, err := h.tokenFor(h.cfg.KthxToken)
		if err != nil {
			h.logger.Error("failed reading kthx token", "error", err)
			writeJSONError(w, http.StatusBadGateway, "proxy credential unavailable")
			return
		}
		if requestPath == "/api/kthx-grants" {
			req.URL.Path = "/api/internal/grants"
		} else if requestPath == "/api/kthx-sites" {
			req.URL.Path = "/api/internal/sites"
		} else {
			req.URL.Path = "/api/internal/sites/" + strings.TrimPrefix(requestPath, "/api/kthx-sites/")
		}
		req.URL.RawPath = ""
		req.Header.Set("X-Kthx-Proxy-Auth", "Bearer "+tok)
		if crew {
			req.Header.Set("X-Kthx-Crew-Session", "1")
		}
		req.Header.Set("X-Kthx-Owner-Login", resolved.login)
		req.Header.Set("X-Kthx-Person-Id", resolved.person.ID)
		req.Header.Set("X-Kthx-Person-Name", resolved.person.Name)
		req.Header.Set("X-Kthx-Person-Login", resolved.login)
		req.Header.Set("X-Kthx-Role", resolved.role)
		req.Header.Set("X-Kthx-Principal-Kind", "human")
		h.kthxProxy.ServeHTTP(w, req)
		return

	case isKthxPassthroughPath(requestPath):
		if h.kthxPassthroughProxy == nil {
			writeJSONError(w, http.StatusServiceUnavailable, "kthx upstream not configured")
			return
		}
		if h.isTailnetHost(req.Host) && h.controlHost != "" {
			req.Host = h.controlHost
		}
		h.kthxPassthroughProxy.ServeHTTP(w, req)
		return

	case requestPath == "/cli" || strings.HasPrefix(requestPath, "/cli/"):
		if h.cliProxy == nil {
			writeJSONError(w, http.StatusServiceUnavailable, "kthx upstream not configured")
			return
		}
		if h.controlHost != "" && h.kthxPassthroughProxy != nil {
			req.Host = h.controlHost
			h.kthxPassthroughProxy.ServeHTTP(w, req)
			return
		}
		h.cliProxy.ServeHTTP(w, req)
		return

	default:
		if h.engineProxy == nil {
			writeJSONError(w, http.StatusServiceUnavailable, "engine upstream not configured")
			return
		}
		if resolved != nil {
			tok, err := h.tokenFor(h.cfg.EngineToken)
			if err != nil {
				h.logger.Error("failed reading engine token", "error", err)
				writeJSONError(w, http.StatusBadGateway, "proxy credential unavailable")
				return
			}
			if crew {
				req.Header.Set("X-Kthx-Crew-Session", "1")
			}
			req.Header.Set("X-Kthx-Proxy-Auth", "Bearer "+tok)
			req.Header.Set("X-Kthx-Person-Id", resolved.person.ID)
			req.Header.Set("X-Kthx-Person-Name", resolved.person.Name)
			req.Header.Set("X-Kthx-Person-Login", resolved.login)
			req.Header.Set("X-Kthx-Role", resolved.role)
		}
		h.engineProxy.ServeHTTP(w, req)
	}
}

func isRexWSRequest(requestPath string) bool {
	_, ok := parseRexTargetID(requestPath)
	return ok
}

func isSitesAPI(p string) bool {
	return p == "/api/kthx-grants" || p == "/api/kthx-sites" || strings.HasPrefix(p, "/api/kthx-sites/")
}

func isKthxPassthroughPath(requestPath string) bool {
	return requestPath == "/sdk.js" ||
		requestPath == "/skill.md" ||
		requestPath == "/api/whoami" ||
		requestPath == "/api/cli" ||
		strings.HasPrefix(requestPath, "/api/cli/") ||
		requestPath == "/api/sites" ||
		strings.HasPrefix(requestPath, "/api/sites/") ||
		strings.HasPrefix(requestPath, "/api/names/") ||
		requestPath == "/api/engine" ||
		strings.HasPrefix(requestPath, "/api/engine/")
}

func consoleOriginAllowed(r *http.Request) bool {
	if (r.Method == http.MethodGet || r.Method == http.MethodHead || r.Method == http.MethodOptions) &&
		!strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		return true
	}
	origin := r.Header.Get("Origin")
	return origin == "" || strings.EqualFold(origin, "https://"+r.Host)
}

func (h *Handler) tokenFor(src tokens.Source) (string, error) {
	if src == nil {
		return "", http.ErrMissingFile
	}
	return src.Token()
}

func (h *Handler) isTailnetHost(hostHeader string) bool {
	return matchHost(h.tailnetHost, hostHeader)
}

func (h *Handler) isControlHost(hostHeader string) bool {
	return matchHost(h.controlHost, hostHeader)
}

func matchHost(expected, hostHeader string) bool {
	if expected == "" {
		return false
	}
	host := strings.ToLower(strings.TrimSpace(hostHeader))
	if parsed, _, err := net.SplitHostPort(host); err == nil {
		host = parsed
	}
	return host == expected
}

func (h *Handler) authenticateControlSession(r *http.Request) (*caller, int, string) {
	if h.cfg.EngineUpstream == nil || h.cfg.People == nil {
		return nil, http.StatusServiceUnavailable, "session verification is unavailable"
	}
	cookie := r.Header.Get("Cookie")
	if !strings.Contains(cookie, "__Host-kthx_session=") {
		return nil, http.StatusForbidden, "sign in to kthx to use chat"
	}
	sessionURL := *h.cfg.EngineUpstream
	sessionURL.Path = strings.TrimRight(sessionURL.Path, "/") + "/internal/auth/session"
	sessionURL.RawQuery = ""
	authReq, err := http.NewRequestWithContext(r.Context(), http.MethodGet, sessionURL.String(), nil)
	if err != nil {
		return nil, http.StatusBadGateway, "session verification unavailable"
	}
	authReq.Host = h.controlHost
	authReq.Header.Set("Cookie", cookie)
	authReq.Header.Set("Accept", "application/json")
	resp, err := h.sessionClient.Do(authReq)
	if err != nil {
		h.logger.Warn("control session lookup failed", "error", err)
		return nil, http.StatusBadGateway, "session verification unavailable"
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, http.StatusBadGateway, "session verification unavailable"
	}
	var payload struct {
		OK    bool `json:"ok"`
		Value struct {
			Principal *struct {
				Kind        string `json:"kind"`
				PersonLogin string `json:"personLogin"`
				DisplayName string `json:"displayName"`
				Role        string `json:"role"`
			} `json:"principal"`
		} `json:"value"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, http.StatusBadGateway, "session verification unavailable"
	}
	if !payload.OK || payload.Value.Principal == nil || payload.Value.Principal.Kind != "human" {
		return nil, http.StatusForbidden, "sign in to kthx to use chat"
	}
	principal := payload.Value.Principal
	login := strings.ToLower(strings.TrimSpace(principal.PersonLogin))
	if login == "" || (principal.Role != "" && principal.Role != "admin") {
		return nil, http.StatusForbidden, "the passkey has no bound owner"
	}
	person, isAdmin, ok := h.cfg.People.Lookup(r.Context(), login)
	if !ok || !isAdmin {
		return nil, http.StatusForbidden, "the passkey owner is not a household admin"
	}
	if name := displayName(principal.DisplayName); name != "" && !strings.EqualFold(name, login) {
		person.Name = name
	}
	return &caller{person: person, login: login, role: "admin"}, 0, ""
}

func displayName(raw string) string {
	name := strings.TrimSpace(raw)
	if !utf8.ValidString(name) || utf8.RuneCountInString(name) > 60 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return ""
	}
	return name
}

func (h *Handler) authenticateTailnet(r *http.Request) (*caller, int, string) {
	if !h.isTrustedPeer(r.RemoteAddr) {
		return nil, http.StatusForbidden, "tailnet identity header came from an untrusted peer"
	}
	login := strings.ToLower(strings.TrimSpace(r.Header.Get("Tailscale-User-Login")))
	if login == "" {
		return nil, http.StatusForbidden, "no tailnet login came with the request"
	}
	if h.cfg.People == nil {
		return nil, http.StatusServiceUnavailable, "people registry is unavailable"
	}
	person, isAdmin, ok := h.cfg.People.Lookup(r.Context(), login)
	if !ok {
		return nil, http.StatusForbidden, "you are not on the household list"
	}
	role := "member"
	if isAdmin {
		role = "admin"
		raw, err := new(mime.WordDecoder).DecodeHeader(r.Header.Get("Tailscale-User-Name"))
		if name := displayName(raw); err == nil && name != "" && !strings.EqualFold(name, login) {
			person.Name = name
		}
	}
	return &caller{person: person, login: login, role: role}, 0, ""
}

func (h *Handler) isTrustedPeer(remoteAddr string) bool {
	if len(h.cfg.TrustedProxies) == 0 {
		return false
	}
	addr, err := parseRemoteIP(remoteAddr)
	if err != nil {
		return false
	}
	for _, prefix := range h.cfg.TrustedProxies {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

func parseRemoteIP(remoteAddr string) (netip.Addr, error) {
	if ap, err := netip.ParseAddrPort(remoteAddr); err == nil {
		return ap.Addr().Unmap(), nil
	}
	addr, err := netip.ParseAddr(remoteAddr)
	if err != nil {
		return netip.Addr{}, err
	}
	return addr.Unmap(), nil
}

func ParseCIDRs(raw string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, part := range strings.Split(raw, ",") {
		trimmed := strings.TrimSpace(part)
		if trimmed == "" {
			continue
		}
		if strings.Contains(trimmed, "/") {
			p, err := netip.ParsePrefix(trimmed)
			if err != nil {
				return nil, err
			}
			out = append(out, p)
			continue
		}
		addr, err := netip.ParseAddr(trimmed)
		if err != nil {
			return nil, err
		}
		bits := 32
		if addr.Is6() {
			bits = 128
		}
		out = append(out, netip.PrefixFrom(addr, bits))
	}
	return out, nil
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}
