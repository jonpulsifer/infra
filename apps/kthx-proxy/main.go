package main

import (
	"context"
	"crypto/tls"
	"errors"
	"flag"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/console"
	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/edge"
	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/gcs"
	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/people"
	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/tokens"
)

func main() {
	mode := flag.String("mode", envOr("KTHX_PROXY_MODE", "console"), "proxy mode: console, edge, or crew")
	flag.Parse()

	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	switch *mode {
	case "console":
		runConsole(logger)
	case "edge":
		runEdge(logger)
	case "crew":
		runCrew(logger)
	default:
		logger.Error("unknown proxy mode", "mode", *mode)
		os.Exit(2)
	}
}

func runConsole(logger *slog.Logger) {
	listenAddr := envOr("LISTEN_ADDR", ":8080")
	tailnetHost := strings.TrimSpace(os.Getenv("TAILNET_HOST"))
	controlHost := strings.TrimSpace(os.Getenv("CONTROL_HOST"))
	trustedRaw := envOr("TRUSTED_PROXIES", "")
	trusted, err := console.ParseCIDRs(trustedRaw)
	if err != nil {
		logger.Error("invalid TRUSTED_PROXIES", "error", err)
		os.Exit(1)
	}

	engineURL := mustParseURL(logger, "ENGINE_UPSTREAM", envOr("ENGINE_UPSTREAM", "http://kthx-engine.kthx-engine.svc.cluster.local:3000"))
	mateURL := mustParseURL(logger, "MATE_UPSTREAM", envOr("MATE_UPSTREAM", "http://mate.mate.svc.cluster.local:8081"))
	var deviceVoiceURL *url.URL
	if raw := strings.TrimSpace(os.Getenv("DEVICE_VOICE_UPSTREAM")); raw != "" {
		deviceVoiceURL = mustParseURL(logger, "DEVICE_VOICE_UPSTREAM", raw)
	}
	kthxURL := mustParseURL(logger, "KTHX_UPSTREAM", envOr("KTHX_UPSTREAM", "http://kthx.kthx.svc.cluster.local:8080"))

	engineTok := tokenSourceFromEnv("ENGINE_TOKEN_FILE")
	mateTok := tokenSourceFromEnv("MATE_TOKEN_FILE")
	kthxTok := tokenSourceFromEnv("KTHX_TOKEN_FILE")

	peopleStore := people.NewStore(
		os.Getenv("PEOPLE_FILE"),
		os.Getenv("PEOPLE_URL"),
		mateTok,
		people.WithFileOwner(os.Getenv("KTHX_OWNER_LOGIN")),
	)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	crewHost := strings.ToLower(strings.TrimSpace(os.Getenv("CREW_HOST")))
	var crew *console.CrewAuth
	if os.Getenv("CREW_OIDC_ENABLED") == "true" {
		if !strings.EqualFold(crewHost, controlHost) && !strings.EqualFold(crewHost, tailnetHost) {
			crew, err = loadCrewAuth(crewHost, peopleStore, mateURL, mateTok)
		} else {
			err = errors.New("Crew host must be separate")
		}
		if err != nil {
			logger.Error("Crew OIDC disabled: invalid configuration")
		}
	}

	if tailnetHost != "" || controlHost != "" || crew != nil {
		go loadPeople(ctx, peopleStore, logger, 10*time.Second)
	}

	handler := console.NewHandler(console.Config{
		CrewHost: crewHost, Crew: crew,
		TailnetHost:         tailnetHost,
		ControlHost:         controlHost,
		TrustedProxies:      trusted,
		EngineUpstream:      engineURL,
		MateUpstream:        mateURL,
		DeviceVoiceUpstream: deviceVoiceURL,
		KthxUpstream:        kthxURL,
		People:              peopleStore,
		EngineToken:         engineTok,
		MateToken:           mateTok,
		KthxToken:           kthxTok,
		Logger:              logger,
		Rex: console.RexConfig{
			RexHost:     strings.TrimSpace(os.Getenv("REX_HOST")),
			TallboyHost: strings.TrimSpace(os.Getenv("REX_TALLBOY_HOST")),
			FleetHosts:  splitCSV(os.Getenv("REX_FLEET_HOSTS")),
			OwnerLogins: splitCSV(os.Getenv("REX_OWNER_LOGINS")),
		},
	})

	srv := &http.Server{
		Addr:              listenAddr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	logger.Info("kthx-proxy listening", "mode", "console", "addr", listenAddr, "tailnetHost", tailnetHost, "controlHost", controlHost)
	serveWithShutdown(ctx, srv, logger)
}

func loadCrewAuth(host string, store *people.Store, mateURL *url.URL, mateToken tokens.Source) (*console.CrewAuth, error) {
	read := func(env string) string {
		file := os.Getenv(env)
		if file == "" {
			return ""
		}
		data, err := os.ReadFile(file)
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(data))
	}
	return console.NewCrewAuth(console.CrewConfig{
		Host: host, Issuer: strings.TrimSpace(os.Getenv("CREW_OIDC_ISSUER")), People: store,
		ClientID: read("CREW_OIDC_CLIENT_ID_FILE"), ClientSecret: read("CREW_OIDC_CLIENT_SECRET_FILE"),
		Mate: mateURL, MateToken: mateToken,
	})
}

func loadPeople(ctx context.Context, store *people.Store, logger *slog.Logger, retry time.Duration) {
	for {
		if err := store.Refresh(ctx); err == nil {
			return
		} else if ctx.Err() == nil {
			logger.Warn("people registry unavailable; retrying", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(retry):
		}
	}
}

func runEdge(logger *slog.Logger) {
	listenAddr := envOr("LISTEN_ADDR", ":8080")
	zone := envOr("KTHX_ZONE", "kthx.dev")
	bucket := envOr("KTHX_SITES_BUCKET", "bluenose-kthx-sites")
	kthxURL := mustParseURL(logger, "KTHX_UPSTREAM", envOr("KTHX_UPSTREAM", "http://kthx.kthx.svc.cluster.local:8080"))
	meKey := strings.TrimSpace(os.Getenv("KTHX_ME_KEY"))
	mePrevKey := strings.TrimSpace(os.Getenv("KTHX_ME_KEY_PREVIOUS"))
	cacheBytes := 64 << 20
	if raw := strings.TrimSpace(os.Getenv("CACHE_MAX_BYTES")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 {
			logger.Error("invalid CACHE_MAX_BYTES", "value", raw, "error", err)
			os.Exit(1)
		}
		cacheBytes = parsed
	}

	store, err := gcs.NewClientFromEnv(nil)
	if err != nil {
		logger.Error("failed to initialize GCS reader", "error", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	cfg := edge.Config{
		Zone:          zone,
		ConsoleHosts:  strings.Split(os.Getenv("KTHX_CONSOLE_HOSTS"), ","),
		SitesBucket:   bucket,
		KthxUpstream:  kthxURL,
		Store:         store,
		MeKey:         meKey,
		MePreviousKey: mePrevKey,
		CacheBytes:    cacheBytes,
		Logger:        logger,
	}
	if os.Getenv("SITES_PRIVATE_TLS") == "true" {
		cfg.PrivateTLS = true
		srv := &http.Server{
			Addr:              listenAddr,
			Handler:           edge.NewHandler(cfg),
			ReadHeaderTimeout: 10 * time.Second,
			TLSConfig:         &tls.Config{MinVersion: tls.VersionTLS12},
		}
		serveWithShutdown(ctx, srv, logger)
		return
	}
	if addr := strings.TrimSpace(os.Getenv("INTERNAL_SITE_ADDR")); addr != "" {
		internal := cfg
		internal.InternalOnly = true
		go serveWithShutdown(ctx, &http.Server{
			Addr:              addr,
			Handler:           edge.NewHandler(internal),
			ReadHeaderTimeout: 10 * time.Second,
		}, logger)
	}

	srv := &http.Server{
		Addr:              listenAddr,
		Handler:           edge.NewHandler(cfg),
		ReadHeaderTimeout: 10 * time.Second,
	}

	logger.Info("kthx-proxy listening", "mode", "edge", "addr", listenAddr, "zone", zone, "bucket", bucket)
	serveWithShutdown(ctx, srv, logger)
}

func serveWithShutdown(ctx context.Context, srv *http.Server, logger *slog.Logger) {
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()

	listen := srv.ListenAndServe
	if srv.TLSConfig != nil {
		listen = func() error { return srv.ListenAndServeTLS("/etc/sites/tls.crt", "/etc/sites/tls.key") }
	}
	if err := listen(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		logger.Error("server exited", "error", err)
		os.Exit(1)
	}
}

func tokenSourceFromEnv(key string) tokens.Source {
	path := strings.TrimSpace(os.Getenv(key))
	if path == "" {
		return nil
	}
	return tokens.NewFileSource(path)
}

func mustParseURL(logger *slog.Logger, name, raw string) *url.URL {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme == "" || u.Host == "" {
		logger.Error("invalid upstream URL", "env", name, "value", raw, "error", err)
		os.Exit(1)
	}
	return u
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func splitCSV(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
