package main

import (
	"context"
	"crypto/tls"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

const crewTLSHost = "crew.kthx.dev"

func crewServer(addr string) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           http.HandlerFunc(serveCrewHealth),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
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

func serveCrewHealth(w http.ResponseWriter, r *http.Request) {
	if r.TLS == nil || r.TLS.ServerName != crewTLSHost || r.Host != crewTLSHost {
		http.Error(w, "misdirected request", http.StatusMisdirectedRequest)
		return
	}
	if r.RequestURI != "/healthz" {
		http.NotFound(w, r)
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
}

func runCrew(logger *slog.Logger) {
	if oidc := os.Getenv("CREW_OIDC_ENABLED"); oidc != "" && oidc != "false" {
		logger.Error("crew mode only supports health checks with OIDC disabled")
		os.Exit(1)
	}
	srv := crewServer(envOr("LISTEN_ADDR", ":8443"))
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()

	// Load the mounted pair at startup; renewal requires a process restart.
	if err := srv.ListenAndServeTLS("/etc/crew-tls/tls.crt", "/etc/crew-tls/tls.key"); !errors.Is(err, http.ErrServerClosed) {
		logger.Error("Crew TLS server exited", "error", err)
		os.Exit(1)
	}
	<-drained
}
