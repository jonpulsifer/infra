package main

import (
	"context"
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

func main() {
	configPath := flag.String("config", "", "Path to bosun's JSON config file (required)")
	verbose := flag.Bool("verbose", false, "Enable debug logging")
	flag.Parse()

	logLevel := new(slog.LevelVar)
	if *verbose {
		logLevel.Set(slog.LevelDebug)
	}
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: logLevel}))

	if *configPath == "" {
		logger.Error("-config is required")
		os.Exit(1)
	}

	cfg, err := LoadConfig(*configPath)
	if err != nil {
		logger.Error("load config", "error", err)
		os.Exit(1)
	}

	auth, err := newAppAuth(cfg.GitHub.AppID, cfg.GitHub.PrivateKeyFile)
	if err != nil {
		logger.Error("init github app auth", "path", cfg.GitHub.PrivateKeyFile, "error", err)
		os.Exit(1)
	}

	if err := os.MkdirAll(cfg.LogDir, 0o755); err != nil {
		logger.Error("create log dir", "error", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	p := newPool(cfg, newGHClient(auth), execLauncher{}, logger)

	if err := p.sweep(ctx); err != nil {
		logger.Error("sweep", "error", err)
		os.Exit(1)
	}
	wanted := 0
	for _, class := range cfg.Classes {
		wanted += class.Warm
	}
	if booted := p.fill(ctx); booted < wanted {
		logger.Warn("warm pool started short; the poll loop keeps trying", "classes", len(cfg.Classes), "booted", booted, "wanted", wanted)
	} else {
		logger.Info("warm pool filled", "classes", len(cfg.Classes), "booted", booted)
	}

	var buildDone chan struct{}
	if cfg.KthxEngine != nil {
		engineTokenRaw, err := os.ReadFile(cfg.KthxEngine.TokenFile)
		if err != nil {
			logger.Error("read kthx engine token file", "path", cfg.KthxEngine.TokenFile, "error", err)
			os.Exit(1)
		}
		builds := &buildSource{
			engine: newEngineClient(cfg.KthxEngine.URL, strings.TrimSpace(string(engineTokenRaw))),
			spawn: func(ctx context.Context, claim *buildClaim) (*skiff, error) {
				return p.spawn(ctx, p.buildBerth(claim))
			},
			logger: logger,
			stats:  p.stats,
		}
		buildDone = make(chan struct{})
		go func() {
			defer close(buildDone)
			builds.buildLoop(ctx, cfg.KthxEngine.Classes, time.Duration(cfg.KthxEngine.PollInterval))
		}()
		logger.Info("kthx engine build source enabled", "classes", cfg.KthxEngine.Classes)
	}

	p.pollLoop(ctx)

	stop()
	logger.Info("draining", "timeout", cfg.DrainTimeout.String())
	drainCtx, cancel := context.WithTimeout(context.Background(), time.Duration(cfg.DrainTimeout))
	defer cancel()
	p.drain(drainCtx)
	if buildDone != nil {
		<-buildDone
	}
	logger.Info("shutting down")
}
