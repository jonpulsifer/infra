package main

import (
	"context"
	"crypto/tls"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/console"
	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/people"
)

const crewTLSHost = "crew.kthx.dev"

func crewServer(addr string, app http.Handler) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           crewHandler(app),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		IdleTimeout:       30 * time.Second,
		TLSConfig: &tls.Config{
			MinVersion: tls.VersionTLS12,
			GetConfigForClient: func(hello *tls.ClientHelloInfo) (*tls.Config, error) {
				if hello.ServerName != crewTLSHost {
					return nil, errors.New("unexpected Crew SNI")
				}
				return nil, nil
			},
		},
	}
}

func crewHandler(app http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS == nil || r.TLS.ServerName != crewTLSHost || r.Host != crewTLSHost {
			http.Error(w, "misdirected request", http.StatusMisdirectedRequest)
			return
		}
		if r.RequestURI != "/healthz" {
			if app == nil || r.URL.Path == "/healthz" {
				http.NotFound(w, r)
			} else if !serveCrewAsset(w, r) {
				if crewDocument(r) {
					w = &crewPageWriter{ResponseWriter: w}
				}
				app.ServeHTTP(w, r)
			}
			return
		}
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("X-Crew-Route", "private-health")
		w.Header().Set("X-Crew-Backend", "crew-proxy")
		_, _ = w.Write([]byte("ok\n"))
	})
}

func nativeCrewApp(ctx context.Context, logger *slog.Logger) (http.Handler, error) {
	switch os.Getenv("CREW_OIDC_ENABLED") {
	case "", "false":
		return nil, nil
	case "true":
	default:
		return nil, errors.New("invalid CREW_OIDC_ENABLED")
	}
	mateURL, err := crewUpstream("MATE_UPSTREAM")
	if err != nil {
		return nil, err
	}
	engineURL, err := crewUpstream("ENGINE_UPSTREAM")
	if err != nil {
		return nil, err
	}
	mateTok := tokenSourceFromEnv("MATE_TOKEN_FILE")
	engineTok := tokenSourceFromEnv("ENGINE_TOKEN_FILE")
	if mateTok == nil || engineTok == nil {
		return nil, errors.New("Crew requires Mate and engine token files")
	}
	var kthxURL *url.URL
	kthxTok := tokenSourceFromEnv("KTHX_TOKEN_FILE")
	_, hasURL := os.LookupEnv("KTHX_UPSTREAM")
	_, hasToken := os.LookupEnv("KTHX_TOKEN_FILE")
	if hasURL || hasToken {
		kthxURL, err = crewUpstream("KTHX_UPSTREAM")
		if err != nil {
			return nil, err
		}
		if kthxTok == nil {
			return nil, errors.New("Crew sites require KTHX_TOKEN_FILE")
		}
		if _, err := kthxTok.Token(); err != nil {
			return nil, errors.New("Crew sites credential unavailable")
		}
	}
	sessionURL := mateURL
	if _, set := os.LookupEnv("CREW_SESSION_UPSTREAM"); set {
		sessionURL, err = crewUpstream("CREW_SESSION_UPSTREAM")
		if err != nil {
			return nil, err
		}
	}
	registry := sessionURL.JoinPath("/api/internal/people")
	store := people.NewStore("", registry.String(), mateTok, people.WithHTTPClient(&http.Client{
		Timeout:       5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}))
	auth, err := loadCrewAuth(crewTLSHost, store, sessionURL, mateTok)
	if err != nil {
		return nil, err
	}
	go loadPeople(ctx, store, logger, 10*time.Second)
	return console.NewHandler(console.Config{
		CrewSites: kthxURL != nil, KthxUpstream: kthxURL, KthxToken: kthxTok,
		CrewHost: crewTLSHost, Crew: auth, People: store, Logger: logger,
		MateUpstream: mateURL, MateToken: mateTok, EngineUpstream: engineURL, EngineToken: engineTok,
	}), nil
}

func crewUpstream(key string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(os.Getenv(key)))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
		u.User != nil || (u.Path != "" && u.Path != "/") || u.RawPath != "" || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("invalid " + key)
	}
	return u, nil
}

func runCrew(logger *slog.Logger) {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	app, err := nativeCrewApp(ctx, logger)
	if err != nil {
		logger.Error("invalid native Crew configuration", "error", err)
		os.Exit(1)
	}
	srv := crewServer(envOr("LISTEN_ADDR", ":8443"), app)
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()

	if err := srv.ListenAndServeTLS("/etc/crew-tls/tls.crt", "/etc/crew-tls/tls.key"); !errors.Is(err, http.ErrServerClosed) {
		logger.Error("Crew TLS server exited", "error", err)
		os.Exit(1)
	}
	<-drained
}
