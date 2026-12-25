package edge

import (
	"errors"
	"fmt"
	"html"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/gcs"
)

const (
	defaultCacheBytes = 64 << 20
	visibilityKey     = "kthx-visibility"
)

var strippedEdgeHeaders = []string{
	"X-Kthx-Internal-Site",
	"X-Kthx-Proxy-Auth",
	"X-Kthx-Owner-Login",
	"X-Kthx-Person-Id",
	"X-Kthx-Person-Name",
	"X-Kthx-Person-Login",
	"X-Kthx-Role",
	"X-Kthx-Principal-Kind",
	"X-Kthx-Created-By",
}

func stripEdgeHeaders(header http.Header) {
	for _, h := range strippedEdgeHeaders {
		header.Del(h)
	}
}

type Config struct {
	InternalOnly  bool
	PrivateTLS    bool
	Zone          string
	ConsoleHosts  []string
	SitesBucket   string
	KthxUpstream  *url.URL
	Store         gcs.ObjectStore
	MeKey         string
	MePreviousKey string
	CacheBytes    int
	Logger        *slog.Logger
	Now           func() time.Time
}

type siteMarker struct {
	exists     bool
	generation string
	visibility string
	epoch      string
}

type Handler struct {
	cfg           Config
	cache         *ByteCache
	apiProxy      *httputil.ReverseProxy
	internalProxy *httputil.ReverseProxy
}

func NewHandler(cfg Config) *Handler {
	if cfg.Zone == "" {
		cfg.Zone = "kthx.dev"
	}
	cfg.Zone = strings.ToLower(strings.TrimPrefix(cfg.Zone, "."))
	if cfg.SitesBucket == "" {
		cfg.SitesBucket = "bluenose-kthx-sites"
	}
	if cfg.CacheBytes <= 0 {
		cfg.CacheBytes = defaultCacheBytes
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}

	h := &Handler{
		cfg:   cfg,
		cache: NewByteCache(cfg.CacheBytes),
	}
	h.cache.now = cfg.Now

	h.apiProxy = &httputil.ReverseProxy{
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(cfg.KthxUpstream)
			stripEdgeHeaders(pr.Out.Header)
			if cfg.InternalOnly {
				pr.Out.Header.Set("X-Kthx-Internal-Site", "1")
			}
			pr.Out.Host = pr.In.Host
			pr.SetXForwarded()
			if cfg.InternalOnly || cfg.PrivateTLS {
				pr.Out.Header.Del("CF-Connecting-IP")
			} else if cf := pr.In.Header.Get("CF-Connecting-IP"); cf != "" {
				pr.Out.Header.Set("CF-Connecting-IP", cf)
			}
		},
		ErrorHandler: h.proxyError,
	}

	h.internalProxy = &httputil.ReverseProxy{
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(cfg.KthxUpstream)
			stripEdgeHeaders(pr.Out.Header)
			pr.Out.Host = cfg.KthxUpstream.Host
			if cfg.InternalOnly {
				pr.Out.Header.Set("X-Kthx-Internal-Site", "1")
				pr.Out.Host = pr.In.Host
			}
			pr.Out.Header.Del("CF-Connecting-IP")
			pr.Out.Header.Del("X-Forwarded-For")
		},
		ModifyResponse: func(resp *http.Response) error {
			resp.Header.Del("X-Frame-Options")
			return nil
		},
		ErrorHandler: h.proxyError,
	}

	return h
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/healthz" || r.URL.Path == "/readyz" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
		return
	}

	zone := h.cfg.Zone
	if h.cfg.InternalOnly {
		zone = "internal." + zone
	}
	site, ok := siteFromHost(r.Host, zone)
	if !ok {
		writeBuiltin404(w, h.cfg.Zone, "no-store")
		return
	}

	if h.cfg.PrivateTLS {
		host := site + "." + zone
		if r.TLS == nil || !strings.EqualFold(r.TLS.ServerName, host) || !strings.EqualFold(strings.TrimSuffix(r.Host, ":443"), host) || site == "hooks" || site == "builds" || site == "crew" || site == "www" {
			http.Error(w, "Misdirected Request", http.StatusMisdirectedRequest)
			return
		}
	}
	reqPath := r.URL.Path
	api := reqPath == "/api" || strings.HasPrefix(reqPath, "/api/") || reqPath == "/files" || strings.HasPrefix(reqPath, "/files/")
	if hasDotSegment(reqPath) {
		writeBuiltin404(w, h.cfg.Zone, cacheControlFor(r))
		return
	}

	preview := r.URL.Query().Has("_preview")
	marker, err := h.lookupMarker(r, site)
	if err != nil {
		h.cfg.Logger.Error("marker lookup failed", "site", site, "error", err)
		http.Error(w, "upstream storage error", http.StatusBadGateway)
		return
	}
	if (marker.visibility == "household") != h.cfg.InternalOnly || (h.cfg.PrivateTLS && (!marker.exists || marker.visibility != "private")) {
		writeBuiltin404(w, h.cfg.Zone, "no-store")
		return
	}
	if api {
		h.apiProxy.ServeHTTP(w, r)
		return
	}
	if !marker.exists {
		if reqPath == "/favicon.ico" {
			h.apiProxy.ServeHTTP(w, r)
			return
		}
		writeBuiltin404(w, h.cfg.Zone, cacheControlFor(r))
		return
	}

	if marker.visibility == "private" {
		person, authed := VerifyHouseholdCookie(r, site, h.cfg.MeKey, h.cfg.MePreviousKey, h.cfg.Now())
		stale := marker.epoch != "" && marker.epoch != person.Epoch
		if !authed || stale || person.Login == "" {
			h.writeSignIn(w, r, site)
			return
		}
	}
	if h.cfg.InternalOnly || marker.visibility == "private" {
		clean := cleanSitePath(reqPath)
		targetPath := "/_internal/private-site/" + site + "/"
		if clean != "" {
			targetPath += clean
			if strings.HasSuffix(reqPath, "/") {
				targetPath += "/"
			}
		}
		cloned := r.Clone(r.Context())
		cloned.URL.Path = targetPath
		cloned.URL.RawQuery = ""
		h.internalProxy.ServeHTTP(w, cloned)
		return
	}

	candidates := candidateObjects(reqPath)
	for _, rel := range candidates {
		obj, found, err := h.lookupObject(r, site, marker.generation, rel, preview)
		if err != nil {
			h.cfg.Logger.Error("object read failed", "site", site, "object", rel, "error", err)
			http.Error(w, "upstream storage error", http.StatusBadGateway)
			return
		}
		if found {
			writeStaticObject(w, rel, obj, cacheControlFor(r))
			return
		}
	}

	if reqPath == "/favicon.ico" {
		h.apiProxy.ServeHTTP(w, r)
		return
	}

	notFoundObj, found, err := h.lookupObject(r, site, marker.generation, "404.html", preview)
	if err == nil && found {
		writeStatic404Object(w, notFoundObj, cacheControlFor(r))
		return
	}
	writeBuiltin404(w, h.cfg.Zone, cacheControlFor(r))
}

func (h *Handler) lookupMarker(r *http.Request, site string) (siteMarker, error) {
	meta, err := h.cfg.Store.Stat(r.Context(), h.cfg.SitesBucket, site+"/.kthx")
	if errors.Is(err, gcs.ErrNotFound) {
		return siteMarker{}, nil
	}
	if err != nil {
		return siteMarker{}, err
	}
	return siteMarker{
		exists:     true,
		generation: meta.Generation,
		visibility: parseVisibility(meta.Metadata[visibilityKey]),
		epoch:      meta.Metadata["kthx-access-epoch"],
	}, nil
}

func (h *Handler) lookupObject(r *http.Request, site, generation, rel string, bypass bool) (*gcs.Object, bool, error) {
	cacheKey := fmt.Sprintf("%s/%s/%s", site, generation, rel)
	if !bypass && generation != "" {
		if cached, ok := h.cache.Get(cacheKey); ok {
			if cached == nil {
				return nil, false, nil
			}
			return cached.(*gcs.Object), true, nil
		}
	}

	obj, err := h.cfg.Store.Get(r.Context(), h.cfg.SitesBucket, site+"/"+rel)
	if errors.Is(err, gcs.ErrNotFound) {
		if !bypass && generation != "" {
			h.cache.Set(cacheKey, nil, 64, 30*time.Second)
		}
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if !bypass && generation != "" {
		h.cache.Set(cacheKey, obj, len(obj.Body)+128, 5*time.Minute)
	}
	return obj, true, nil
}

func (h *Handler) proxyError(w http.ResponseWriter, r *http.Request, err error) {
	h.cfg.Logger.Error("edge upstream proxy error", "host", r.Host, "path", r.URL.Path, "error", err)
	http.Error(w, "upstream unavailable", http.StatusBadGateway)
}

func parseVisibility(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "unlisted":
		return "unlisted"
	case "household":
		return "household"
	case "private":
		return "private"
	default:
		return "public"
	}
}

func siteFromHost(rawHost, zone string) (string, bool) {
	host := strings.TrimSpace(rawHost)
	if splitHost, _, err := net.SplitHostPort(host); err == nil {
		host = splitHost
	} else if idx := strings.LastIndex(host, ":"); idx > 0 && !strings.Contains(host, "]") {
		host = host[:idx]
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	suffix := "." + zone
	if !strings.HasSuffix(host, suffix) {
		return "", false
	}
	label := strings.TrimSuffix(host, suffix)
	if label == "" || len(label) > 63 {
		return "", false
	}
	for i := 0; i < len(label); i++ {
		c := label[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-') {
			return "", false
		}
	}
	return label, true
}

func hasDotSegment(rawPath string) bool {
	if strings.ContainsRune(rawPath, '\\') || strings.ContainsRune(rawPath, 0) {
		return true
	}
	trimmed := strings.Trim(rawPath, "/")
	if trimmed == "" {
		return false
	}
	for _, seg := range strings.Split(trimmed, "/") {
		if seg == "" || strings.HasPrefix(seg, ".") {
			return true
		}
	}
	return false
}

func cleanSitePath(rawPath string) string {
	return strings.Trim(rawPath, "/")
}

func candidateObjects(rawPath string) []string {
	if rawPath == "" || rawPath == "/" {
		return []string{"index.html"}
	}
	clean := strings.Trim(rawPath, "/")
	if clean == "" {
		return []string{"index.html"}
	}
	if strings.HasSuffix(rawPath, "/") {
		return []string{clean + "/index.html"}
	}
	return []string{clean, clean + "/index.html"}
}

func cacheControlFor(r *http.Request) string {
	if r.URL.Query().Has("_preview") {
		return "no-store"
	}
	return "no-cache"
}

func contentTypeFor(name, stored string) string {
	if stored != "" && stored != "application/octet-stream" {
		return stored
	}
	ext := strings.ToLower(path.Ext(name))
	switch ext {
	case ".html", ".htm":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".json":
		return "application/json; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".txt", ".md":
		return "text/plain; charset=utf-8"
	case ".ico":
		return "image/x-icon"
	case ".woff2":
		return "font/woff2"
	}
	if guessed := mime.TypeByExtension(ext); guessed != "" {
		return guessed
	}
	return "application/octet-stream"
}

func writeStaticObject(w http.ResponseWriter, rel string, obj *gcs.Object, cacheControl string) {
	w.Header().Set("Content-Type", contentTypeFor(rel, obj.ContentType))
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if obj.ETag != "" {
		w.Header().Set("ETag", obj.ETag)
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(obj.Body)
}

func writeStatic404Object(w http.ResponseWriter, obj *gcs.Object, cacheControl string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusNotFound)
	_, _ = w.Write(obj.Body)
}

func writeBuiltin404(w http.ResponseWriter, zone, cacheControl string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusNotFound)
	_, _ = fmt.Fprintf(w, "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>404 | kthx</title><body style='font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1rem'><h1>404</h1><p>Nothing is published at this address.</p><p><a href='https://%s'>%s</a></p>", zone, zone)
}

func (h *Handler) writeSignIn(w http.ResponseWriter, r *http.Request, site string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	next := r.URL.RequestURI()
	if r.URL.Query().Has("_preview") || strings.HasPrefix(next, "//") {
		next = "/"
	}
	open := "/open-site/" + site + "?next=" + url.QueryEscape(next)
	navigation := r.Header.Get("Sec-Fetch-Mode") == "navigate" && r.Header.Get("Sec-Fetch-Dest") == "document" &&
		(r.Header.Get("Sec-Fetch-Site") == "same-site" || r.Header.Get("Sec-Fetch-User") == "?1")
	if r.Method == http.MethodGet && (h.cfg.PrivateTLS || navigation) && len(h.cfg.ConsoleHosts) > 0 {
		if host := strings.TrimSpace(h.cfg.ConsoleHosts[0]); host != "" {
			w.Header().Set("Location", "https://"+host+open)
			w.WriteHeader(http.StatusFound)
			return
		}
	}
	w.WriteHeader(http.StatusUnauthorized)
	if h.cfg.PrivateTLS {
		return
	}
	title, prompt := "Private site", "Sign in as the site owner or an invited viewer."
	_, _ = fmt.Fprintf(w, `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>%s | kthx</title><body style="background:#150b22;color:#f7f0fc;font:16px/1.5 system-ui,sans-serif;text-align:center;margin:20vh auto;padding:1rem"><h1>%s</h1><p>%s</p>`, title, title, prompt)
	links := 0
	for _, raw := range h.cfg.ConsoleHosts {
		host := strings.TrimSpace(raw)
		if host == "" {
			continue
		}
		link := html.EscapeString("https://" + host + open)
		links++
		if links == 1 {
			_, _ = fmt.Fprintf(w, `<p><a style="display:inline-block;padding:.65rem 1rem;border-radius:2rem;background:#c3fa63;color:#150b22;font-weight:bold;text-decoration:none" href="%s" target="_blank" rel="noopener noreferrer">Open site</a></p>`, link)
			continue
		}
		if links == 2 {
			_, _ = fmt.Fprint(w, `<details><summary style="cursor:pointer">Use another console</summary>`)
		}
		_, _ = fmt.Fprintf(w, `<p><a style="color:#ffa5dc" href="%s" target="_blank" rel="noopener noreferrer">Open via %s</a></p>`, link, html.EscapeString(host))
	}
	if links > 1 {
		_, _ = fmt.Fprint(w, `</details>`)
	}
}
