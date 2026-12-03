package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type skiff struct {
	id       string
	class    string
	runnerID int64
	paths    skiffPaths
	slot     int
	mintedAt time.Time

	mu            sync.Mutex
	everOnline    bool
	offlineStreak int
	busySince     time.Time
	exitReason    string
	deregistered  bool

	helpersLog *os.File
	helpers    []proc
	ch         proc

	build   bool
	buildID string
	done    chan struct{}
}

func (s *skiff) observe(now time.Time, status string, busy bool) (justConnected bool, offlineStreak int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	justConnected = status == "online" && !s.everOnline
	if justConnected {
		s.everOnline = true
	}
	if status == "offline" {
		s.offlineStreak++
	} else {
		s.offlineStreak = 0
	}
	if busy && s.busySince.IsZero() {
		s.busySince = now
	}
	return justConnected, s.offlineStreak
}

func (s *skiff) streak() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.offlineStreak
}

func (s *skiff) busy() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.busySince.IsZero()
}

func (s *skiff) busyFor(now time.Time) time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busySince.IsZero() {
		return 0
	}
	return now.Sub(s.busySince)
}

func (s *skiff) markBusyFromBoot() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.busySince = s.mintedAt
}

func (s *skiff) verdict(now time.Time, maxLifetime time.Duration, fresh bool) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.busySince.IsZero() && s.everOnline && s.offlineStreak >= wedgeThreshold:
		return exitWedged
	case !s.busySince.IsZero() && maxLifetime > 0 && now.Sub(s.busySince) > maxLifetime:
		return exitLifetime
	case fresh && s.busySince.IsZero() && now.Sub(s.mintedAt) > jitExpiry:
		return exitJITExpired
	}
	return ""
}

func (s *skiff) condemn(reason string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.exitReason != "" {
		return false
	}
	s.exitReason = reason
	return true
}

func (s *skiff) reason() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.exitReason
}

func (s *skiff) scuttle() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.deregistered = true
	s.exitReason = exitDrained
}

func (s *skiff) registered() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.build && !s.deregistered
}

type pool struct {
	cfg    *Config
	gh     githubClient
	launch launcher
	logger *slog.Logger
	stats  *metrics
	host   string
	now    func() time.Time

	mu            sync.Mutex
	skiffs        map[string]*skiff
	slots         map[string]map[int]struct{}
	draining      bool
	booting       map[string]int
	spawnFailures map[string]int
	holdoff       map[string]int
}

const maxHoldoffShift = 6

func newPool(cfg *Config, gh githubClient, launch launcher, logger *slog.Logger) *pool {
	host, _ := os.Hostname()
	return &pool{
		cfg:           cfg,
		gh:            gh,
		launch:        launch,
		logger:        logger,
		stats:         newMetrics(),
		host:          host,
		now:           time.Now,
		skiffs:        map[string]*skiff{},
		slots:         map[string]map[int]struct{}{},
		booting:       map[string]int{},
		spawnFailures: map[string]int{},
		holdoff:       map[string]int{},
	}
}

func (p *pool) runnerName(id string) string {
	if p.host == "" {
		return "skiff-" + id
	}
	return "skiff-" + p.host + "-" + id
}

func workspaceSlotName(className string, slot int) string {
	return fmt.Sprintf("%s-%d.img", className, slot)
}

func (p *pool) claimSlot(className string) int {
	p.mu.Lock()
	defer p.mu.Unlock()
	claimed, ok := p.slots[className]
	if !ok {
		claimed = map[int]struct{}{}
		p.slots[className] = claimed
	}
	for slot := 0; ; slot++ {
		if _, taken := claimed[slot]; !taken {
			claimed[slot] = struct{}{}
			return slot
		}
	}
}

func (p *pool) releaseSlot(className string, slot int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.slots[className], slot)
}

func (p *pool) publish() {
	if p.cfg.MetricsFile == "" {
		return
	}
	live := map[string]poolState{}
	desired := map[string]int{}
	for name, class := range p.cfg.Classes {
		desired[name] = class.Warm
	}
	p.mu.Lock()
	for _, s := range p.skiffs {
		state := live[s.class]
		if s.busy() {
			state.busy++
		} else {
			state.idle++
		}
		live[s.class] = state
	}
	p.mu.Unlock()

	if err := writeTextfile(p.cfg.MetricsFile, p.stats.render(live, desired)); err != nil {
		p.logger.Warn("write metrics", "path", p.cfg.MetricsFile, "error", err)
	}
}

func (p *pool) sweep(ctx context.Context) error {
	if err := os.MkdirAll(p.cfg.RuntimeDir, 0o755); err != nil {
		return fmt.Errorf("sweep: ensure runtime dir: %w", err)
	}
	entries, err := os.ReadDir(p.cfg.RuntimeDir)
	if err != nil {
		return fmt.Errorf("sweep: reading %s: %w", p.cfg.RuntimeDir, err)
	}
	for _, e := range entries {
		path := filepath.Join(p.cfg.RuntimeDir, e.Name())
		if e.IsDir() {
			if idRaw, err := os.ReadFile(filepath.Join(path, "runner-id")); err == nil {
				if id, perr := strconv.ParseInt(strings.TrimSpace(string(idRaw)), 10, 64); perr == nil {
					if err := p.gh.DeleteRunner(ctx, p.cfg.Repo, id); err != nil && !runnerGone(err) {
						p.logger.Warn("sweep: delete stale runner", "skiff", e.Name(), "runner_id", id, "error", err)
						keepRunnerID(path, id, p.logger)
						continue
					}
				}
			}
		}
		if err := os.RemoveAll(path); err != nil {
			p.logger.Warn("sweep: remove stale state", "path", path, "error", err)
		}
	}
	p.sweepWorkspaces()
	return nil
}

func (p *pool) sweepWorkspaces() {
	entries, err := os.ReadDir(p.cfg.WorkspaceDir)
	if err != nil {
		if !os.IsNotExist(err) {
			p.logger.Warn("sweep: reading workspaces", "path", p.cfg.WorkspaceDir, "error", err)
		}
		return
	}
	keep := map[string]struct{}{}
	for name, class := range p.cfg.Classes {
		if !class.Persist {
			continue
		}
		for slot := 0; slot < class.Warm; slot++ {
			keep[workspaceSlotName(name, slot)] = struct{}{}
		}
	}
	for _, e := range entries {
		if _, ok := keep[e.Name()]; ok {
			continue
		}
		path := filepath.Join(p.cfg.WorkspaceDir, e.Name())
		if err := os.RemoveAll(path); err != nil {
			p.logger.Warn("sweep: remove stale workspace", "path", path, "error", err)
		}
	}
}

func (p *pool) fill(ctx context.Context) int { return p.bootShortfall(ctx, 0) }

func (p *pool) topUp(ctx context.Context) int { return p.bootShortfall(ctx, 1) }

func (p *pool) bootShortfall(ctx context.Context, perClass int) int {
	booted := 0
	for _, name := range sortedClasses(p.cfg.Classes) {
		if p.heldBack(name) {
			continue
		}
		short := p.shortfall(name)
		if perClass > 0 && short > perClass {
			short = perClass
		}
		for range short {
			if _, err := p.spawn(ctx, p.runnerBerth(name)); err != nil {
				p.spawnFailed(name)
				break
			}
			p.spawnSucceeded(name)
			booted++
		}
	}
	return booted
}

func (p *pool) heldBack(className string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.holdoff[className] <= 0 {
		return false
	}
	p.holdoff[className]--
	return true
}

func (p *pool) spawnFailed(className string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.spawnFailures[className]++
	hold := 1 << min(p.spawnFailures[className], maxHoldoffShift)
	p.holdoff[className] = hold
}

func (p *pool) spawnSucceeded(className string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.spawnFailures, className)
	delete(p.holdoff, className)
}

func (p *pool) shortfall(className string) int {
	class, ok := p.cfg.Classes[className]
	if !ok {
		return 0
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.draining {
		return 0
	}
	have := p.booting[className]
	for _, s := range p.skiffs {
		if s.class == className && !s.build {
			have++
		}
	}
	if have >= class.Warm {
		return 0
	}
	return class.Warm - have
}

func (p *pool) reserve(className string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.booting[className]++
}

func (p *pool) release(className string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.booting[className]--; p.booting[className] <= 0 {
		delete(p.booting, className)
	}
}

func sortedClasses(classes map[string]Class) []string {
	names := make([]string, 0, len(classes))
	for name := range classes {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

type berth struct {
	class   string
	noun    string
	fields  []any
	mint    func(ctx context.Context, logger *slog.Logger, id string) error
	prepare func(logger *slog.Logger, s *skiff, hullDigest string) error
	booted  func() []any
}

func (p *pool) runnerBerth(className string) berth {
	var runnerID int64
	var jitConfig string
	return berth{
		class: className,
		noun:  "skiff",
		mint: func(ctx context.Context, logger *slog.Logger, id string) error {
			var err error
			runnerID, jitConfig, err = p.gh.GenerateJITConfig(ctx, p.cfg.Repo, p.runnerName(id), []string{className})
			if err != nil {
				p.stats.githubError()
				logger.Error("generate jitconfig", "error", err)
			}
			return err
		},
		prepare: func(logger *slog.Logger, s *skiff, hullDigest string) error {
			s.runnerID = runnerID
			if err := p.writeState(s.paths.dir, runnerID, jitConfig, hullDigest); err != nil {
				logger.Error("write state", "error", err)
				return err
			}
			return nil
		},
		booted: func() []any { return []any{"runner_id", runnerID} },
	}
}

func (p *pool) buildBerth(claim *buildClaim) berth {
	return berth{
		class:  claim.Class,
		noun:   "build skiff",
		fields: []any{"build_id", claim.ID},
		mint:   func(context.Context, *slog.Logger, string) error { return nil },
		prepare: func(logger *slog.Logger, s *skiff, hullDigest string) error {
			s.build = true
			s.buildID = claim.ID
			s.markBusyFromBoot()
			s.done = make(chan struct{})
			if err := p.writeBuildState(s.paths.dir, claim.Request, hullDigest); err != nil {
				logger.Error("write build state", "error", err)
				return err
			}
			return nil
		},
		booted: func() []any { return nil },
	}
}

func (p *pool) spawn(ctx context.Context, b berth) (*skiff, error) {
	p.mu.Lock()
	if p.draining {
		p.mu.Unlock()
		return nil, errDraining
	}
	p.booting[b.class]++
	p.mu.Unlock()
	defer p.release(b.class)

	logger := p.logger.With("class", b.class).With(b.fields...)

	class, ok := p.cfg.Classes[b.class]
	if !ok {
		logger.Error("spawn: unknown class")
		return nil, fmt.Errorf("unknown class %q", b.class)
	}

	id, err := newSkiffID()
	if err != nil {
		logger.Error("generate skiff id", "error", err)
		return nil, err
	}
	logger = logger.With("skiff", id)

	h, err := loadHull(class.Hull)
	if err != nil {
		logger.Error("load hull", "error", err)
		return nil, err
	}

	paths, err := resolvePaths(p.cfg.RuntimeDir, p.cfg.LogDir, id, h.manifest.Devices)
	if err != nil {
		logger.Error("resolve paths", "error", err)
		return nil, err
	}

	if err := b.mint(ctx, logger, id); err != nil {
		return nil, err
	}

	slot := -1
	if class.Workspace != "" {
		if class.Persist {
			slot = p.claimSlot(b.class)
			paths.workspace = filepath.Join(p.cfg.WorkspaceDir, workspaceSlotName(b.class, slot))
			logger = logger.With("workspace_slot", slot)
		} else {
			paths.workspace = filepath.Join(p.cfg.WorkspaceDir, id+".img")
		}
	}
	s := &skiff{id: id, class: b.class, paths: paths, slot: slot, mintedAt: p.now()}

	if err := b.prepare(logger, s, h.digest); err != nil {
		s.condemn(exitBootFailed)
		p.retire(ctx, s, logger)
		return nil, err
	}

	if err := p.boot(s, h, class, logger); err != nil {
		logger.Error("boot", "error", err)
		s.condemn(exitBootFailed)
		p.retire(ctx, s, logger)
		return nil, err
	}

	p.mu.Lock()
	if p.draining {
		p.mu.Unlock()
		logger.Info("drain: scuttling " + b.noun + " spawned mid-stop")
		s.condemn(exitDrained)
		p.retire(ctx, s, logger)
		return nil, errDraining
	}
	p.skiffs[id] = s
	p.mu.Unlock()

	p.stats.boot(b.class)
	logger.Info(b.noun+" booted", b.booted()...)
	p.publish()
	go p.awaitExit(ctx, s, logger)
	return s, nil
}

func (p *pool) writeState(dir string, runnerID int64, jitConfig, hullDigest string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "jitconfig"), []byte(jitConfig), 0o400); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "runner-id"), []byte(strconv.FormatInt(runnerID, 10)), 0o600); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "hull"), []byte(hullDigest), 0o600)
}

func (p *pool) writeBuildState(dir string, request json.RawMessage, hullDigest string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "request.json"), request, 0o400); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "hull"), []byte(hullDigest), 0o600)
}

func (p *pool) boot(s *skiff, h *hull, class Class, logger *slog.Logger) error {
	helpersLog, err := os.OpenFile(filepath.Join(p.cfg.LogDir, s.id+".helpers.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return fmt.Errorf("open helpers log: %w", err)
	}
	s.helpersLog = helpersLog

	if s.paths.workspace != "" {
		if err := ensureWorkspace(s.paths.workspace, class.Workspace, class.Persist); err != nil {
			return fmt.Errorf("create workspace disk: %w", err)
		}
	}

	virtiofsd := binPath(p.cfg.Bin.Virtiofsd, "virtiofsd")

	if err := p.startHelper(s, virtiofsd, virtiofsdArgs(s.paths.credSock, s.paths.dir, false)); err != nil {
		return fmt.Errorf("start credential virtiofsd: %w", err)
	}

	if err := os.MkdirAll(s.paths.diagDir, 0o755); err != nil {
		return fmt.Errorf("create diag dir: %w", err)
	}
	if err := p.startHelper(s, virtiofsd, virtiofsdArgs(s.paths.diagSock, s.paths.diagDir, false)); err != nil {
		return fmt.Errorf("start diag virtiofsd: %w", err)
	}

	for i, dev := range h.manifest.Devices {
		if dev.Share == nil {
			continue
		}
		if err := p.startHelper(s, virtiofsd, virtiofsdArgs(s.paths.deviceSocks[i], dev.Share.Host, dev.Share.RO)); err != nil {
			return fmt.Errorf("start device virtiofsd %s: %w", dev.Share.Tag, err)
		}
	}

	if err := p.startHelper(s, binPath(p.cfg.Bin.Passt, "passt"), passtArgs(s.paths.netSock)); err != nil {
		return fmt.Errorf("start passt: %w", err)
	}

	chProc, err := p.launch.Start(binPath(p.cfg.Bin.CloudHypervisor, "cloud-hypervisor"), chArgs(h, class, s.id, s.paths, hostServices{cacheURL: p.cfg.CacheURL, buildkitURL: p.cfg.BuildkitURL}, s.build), helpersLog, helpersLog)
	if err != nil {
		return fmt.Errorf("start cloud-hypervisor: %w", err)
	}
	s.ch = chProc

	return nil
}

func (p *pool) startHelper(s *skiff, name string, args []string) error {
	pr, err := p.launch.Start(name, args, s.helpersLog, s.helpersLog)
	if err != nil {
		return err
	}
	s.helpers = append(s.helpers, pr)
	go func() { _ = pr.Wait() }()
	return nil
}

func binPath(override, fallback string) string {
	if override != "" {
		return override
	}
	return fallback
}

func (p *pool) awaitExit(ctx context.Context, s *skiff, logger *slog.Logger) {
	err := s.ch.Wait()
	if err != nil {
		s.condemn(exitKilled)
	}
	logger.Info("skiff halted", "error", err)

	if !s.build {
		p.reserve(s.class)
		defer p.release(s.class)
	}

	p.retire(ctx, s, logger)
	if s.build {
		close(s.done)
		return
	}
	if ctx.Err() != nil {
		return
	}
	p.spawn(ctx, p.runnerBerth(s.class))
}

func (p *pool) retire(ctx context.Context, s *skiff, logger *slog.Logger) {
	reason := s.reason()
	if reason == "" {
		reason = exitCompleted
	}
	p.stats.exit(s.class, reason)

	for _, h := range s.helpers {
		killBestEffort(h, logger, "helper")
	}
	killBestEffort(s.ch, logger, "cloud-hypervisor")
	if s.helpersLog != nil {
		s.helpersLog.Close()
	}

	deregistered := true
	if s.registered() {
		dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		switch err := p.gh.DeleteRunner(dctx, p.cfg.Repo, s.runnerID); {
		case err == nil:
		case runnerGone(err):
			logger.Info("runner already gone", "runner_id", s.runnerID)
		default:
			logger.Warn("delete runner on retire", "runner_id", s.runnerID, "error", err)
			deregistered = false
		}
	}

	if deregistered {
		os.RemoveAll(s.paths.dir)
	} else {
		keepRunnerID(s.paths.dir, s.runnerID, logger)
	}
	if s.paths.workspace != "" {
		if s.slot >= 0 {
			p.releaseSlot(s.class, s.slot)
		} else {
			os.Remove(s.paths.workspace)
		}
	}
	for _, sock := range s.paths.sockets() {
		os.Remove(sock)
		os.Remove(sock + ".pid")
		os.Remove(sock + ".repair")
	}

	p.mu.Lock()
	delete(p.skiffs, s.id)
	p.mu.Unlock()
}

func keepRunnerID(dir string, runnerID int64, logger *slog.Logger) {
	entries, err := os.ReadDir(dir)
	if err != nil && !os.IsNotExist(err) {
		logger.Warn("keep runner-id: read state dir", "path", dir, "error", err)
		return
	}
	for _, e := range entries {
		if e.Name() == "runner-id" {
			continue
		}
		if err := os.RemoveAll(filepath.Join(dir, e.Name())); err != nil {
			logger.Warn("keep runner-id: remove state", "path", filepath.Join(dir, e.Name()), "error", err)
		}
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		logger.Warn("keep runner-id: ensure state dir", "path", dir, "error", err)
		return
	}
	if err := os.WriteFile(filepath.Join(dir, "runner-id"), []byte(strconv.FormatInt(runnerID, 10)), 0o600); err != nil {
		logger.Warn("keep runner-id: write id", "path", dir, "error", err)
	}
}

func killBestEffort(pr proc, logger *slog.Logger, what string) {
	if pr == nil {
		return
	}
	if err := pr.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
		logger.Warn("kill "+what, "error", err)
	}
}

func (p *pool) pollLoop(ctx context.Context) {
	ticker := time.NewTicker(time.Duration(p.cfg.PollInterval))
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			p.pollOnce(ctx)
		}
	}
}

func (p *pool) pollOnce(ctx context.Context) {
	for _, s := range p.snapshot() {
		p.pollSkiff(ctx, s)
	}
	p.publish()

	if n := p.topUp(ctx); n > 0 {
		p.logger.Info("warm pool topped up", "booted", n)
		p.publish()
	}
}

func (p *pool) pollSkiff(ctx context.Context, s *skiff) {
	if s.build {
		p.pollBuildSkiff(s)
		return
	}
	logger := p.logger.With("skiff", s.id, "class", s.class)
	status, busy, err := p.gh.GetRunner(ctx, p.cfg.Repo, s.runnerID)
	if err != nil {
		p.stats.githubError()
		logger.Warn("poll runner status", "error", err)
		p.reap(s, p.now(), logger, false)
		return
	}

	now := p.now()
	justConnected, _ := s.observe(now, status, busy)
	if justConnected {
		p.stats.online(s.class, now.Sub(s.mintedAt).Seconds())
		if err := os.Remove(filepath.Join(s.paths.dir, "jitconfig")); err != nil && !os.IsNotExist(err) {
			logger.Warn("delete jitconfig", "error", err)
		} else {
			logger.Info("runner online, jitconfig revoked")
		}
	}

	p.reap(s, now, logger, true)
}

func (p *pool) reap(s *skiff, now time.Time, logger *slog.Logger, fresh bool) {
	switch reason := s.verdict(now, p.maxLifetime(s.class), fresh); reason {
	case exitWedged:
		logger.Warn("wedged guest: went offline with the VMM still alive", "consecutive_polls", s.streak())
		s.condemn(reason)
		killBestEffort(s.ch, logger, "wedged cloud-hypervisor")
	case exitLifetime:
		logger.Info("max lifetime exceeded, recycling", "busy_for", s.busyFor(now))
		s.condemn(reason)
		killBestEffort(s.ch, logger, "expired cloud-hypervisor")
	case exitJITExpired:
		logger.Info("idle past JIT expiry, recycling")
		s.condemn(reason)
		killBestEffort(s.ch, logger, "idle-expired cloud-hypervisor")
	}
}

func (p *pool) pollBuildSkiff(s *skiff) {
	now := p.now()
	if s.verdict(now, p.maxLifetime(s.class), true) != exitLifetime {
		return
	}
	logger := p.logger.With("skiff", s.id, "class", s.class, "build_id", s.buildID)
	logger.Info("build max lifetime exceeded, killing", "running_for", s.busyFor(now))
	s.condemn(exitLifetime)
	killBestEffort(s.ch, logger, "expired cloud-hypervisor")
}

func (p *pool) drain(ctx context.Context) {
	p.mu.Lock()
	p.draining = true
	p.mu.Unlock()
	defer p.publish()
	p.scuttleIdle(ctx)
	check := time.NewTicker(100 * time.Millisecond)
	defer check.Stop()
	poll := time.NewTicker(time.Duration(p.cfg.PollInterval))
	defer poll.Stop()
	for {
		if p.empty() {
			return
		}
		select {
		case <-ctx.Done():
			p.logger.Warn("drain budget exhausted, killing remaining skiffs")
			p.killRemaining()
			p.awaitEmpty(30 * time.Second)
			return
		case <-poll.C:
			p.pollOnce(ctx)
			p.scuttleIdle(ctx)
		case <-check.C:
		}
	}
}

func (p *pool) snapshot() []*skiff {
	p.mu.Lock()
	defer p.mu.Unlock()
	skiffs := make([]*skiff, 0, len(p.skiffs))
	for _, s := range p.skiffs {
		skiffs = append(skiffs, s)
	}
	return skiffs
}

func (p *pool) empty() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.skiffs) > 0 {
		return false
	}
	for _, n := range p.booting {
		if n > 0 {
			return false
		}
	}
	return true
}

func (p *pool) scuttleIdle(ctx context.Context) {
	for _, s := range p.snapshot() {
		if s.build {
			continue
		}
		if s.busy() || s.reason() != "" {
			continue
		}
		logger := p.logger.With("skiff", s.id, "class", s.class)
		if err := p.gh.DeleteRunner(ctx, p.cfg.Repo, s.runnerID); err != nil {
			logger.Info("drain: leaving skiff to finish", "error", err)
			continue
		}
		s.scuttle()
		logger.Info("drain: idle skiff scuttled")
		killBestEffort(s.ch, logger, "drained cloud-hypervisor")
	}
}

func (p *pool) killRemaining() {
	for _, s := range p.snapshot() {
		if !s.condemn(exitDrained) {
			continue
		}
		killBestEffort(s.ch, p.logger.With("skiff", s.id, "class", s.class), "cloud-hypervisor at drain deadline")
	}
}

func (p *pool) awaitEmpty(limit time.Duration) {
	deadline := time.Now().Add(limit)
	for !p.empty() && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
}

func (p *pool) maxLifetime(className string) time.Duration {
	return time.Duration(p.cfg.Classes[className].MaxLifetime)
}

func newSkiffID() (string, error) {
	b := make([]byte, 5)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}
