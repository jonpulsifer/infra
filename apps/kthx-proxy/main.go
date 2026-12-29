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

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/edge"
	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/gcs"
)

func main() {
	mode := flag.String("mode", envOr("KTHX_PROXY_MODE", "edge"), "proxy mode: edge")
	flag.Parse()

	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	if *mode != "edge" {
		logger.Error("unsupported proxy mode", "mode", *mode)
		os.Exit(2)
	}
	runEdge(logger)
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
