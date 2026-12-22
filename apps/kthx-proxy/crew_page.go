package main

import (
	"net/http"
	"strings"
)

func crewDocument(r *http.Request) bool {
	p := r.URL.Path
	if p == "/api" || strings.HasPrefix(p, "/api/") || p == "/talk" || (strings.HasPrefix(p, "/internal/") && p != "/internal/auth/tailscale/callback") {
		return false
	}
	return r.Method == http.MethodGet && strings.EqualFold(r.Header.Get("Sec-Fetch-Mode"), "navigate") && strings.Contains(r.Header.Get("Accept"), "text/html")
}

type crewPageWriter struct {
	http.ResponseWriter
	replaced bool
}

func (w *crewPageWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *crewPageWriter) WriteHeader(status int) {
	if w.replaced {
		return
	}
	if status != 502 && status != 503 && status != 504 {
		w.ResponseWriter.WriteHeader(status)
		return
	}
	w.replaced = true
	h := w.Header()
	cookies := h.Values("Set-Cookie")
	clear(h)
	for _, cookie := range cookies {
		h.Add("Set-Cookie", cookie)
	}
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Retry-After", "5")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
	w.ResponseWriter.WriteHeader(status)
	_, _ = w.ResponseWriter.Write([]byte(crewPage))
}
func (w *crewPageWriter) Write(p []byte) (int, error) {
	if w.replaced {
		return len(p), nil
	}
	return w.ResponseWriter.Write(p)
}

const crewPage = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crew · Connection interrupted</title><style>
body{margin:0;min-height:100svh;display:grid;place-items:center;background:#100b1c;color:#faf5ff;font:1rem/1.55 system-ui}
main{margin:1rem;padding:clamp(1.5rem,6vw,3rem);border:1px solid #493258;border-radius:1.5rem;background:radial-gradient(ellipse at top right,#42203e,transparent 70%),#1c142b}
b{color:#ff60ba;font:700 1.25rem monospace}h1{letter-spacing:-.045em;line-height:1.1}p{color:#d7cbe4}a{display:inline-block;margin-top:1rem;padding:.7rem 1.2rem;background:#c3fa63;color:#160d23;font-weight:bold;text-decoration:none;border-radius:2rem}a:hover{text-decoration:underline}
</style><main><b>kthx / Crew</b><h1>Connection interrupted</h1><p>Crew isn’t responding. Give it a few seconds, then try again.</p><a href="/">Return to Crew</a></main></html>`
