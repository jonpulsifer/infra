package main

import (
	"embed"
	"net/http"
)

//go:embed crew/*.png crew/manifest.webmanifest crew/worker.js
var crewFiles embed.FS

func serveCrewAsset(w http.ResponseWriter, r *http.Request) bool {
	var file, mime string
	switch r.RequestURI {
	case "/__crew/manifest.webmanifest":
		file, mime = "crew/manifest.webmanifest", "application/manifest+json"
	case "/__crew/icon-180.png", "/__crew/icon-192.png", "/__crew/icon-512.png", "/__crew/maskable-512.png":
		file, mime = r.RequestURI[len("/__"):], "image/png"
	case "/crew-sw.js":
		file, mime = "crew/worker.js", "text/javascript; charset=utf-8"
	default:
		return false
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return true
	}
	data, err := crewFiles.ReadFile(file)
	if err != nil {
		http.NotFound(w, r)
		return true
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	if r.Method == http.MethodGet {
		_, _ = w.Write(data)
	}
	return true
}
