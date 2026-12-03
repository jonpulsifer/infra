package fleetboot

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/jonpulsifer/infra/apps/fleetd/protocol"
)

type Host interface {
	Run(ctx context.Context, name string, args ...string) ([]byte, error)
	IsBlockDevice(path string) bool
	IsMountpoint(path string) bool
	Mount(source, target, fstype, data string) error
	Remount(target string) error
	Unmount(target string) error
	ClearImmutable(path string) error
	Sync()
	Reboot(off bool) error
}

type Reporter interface {
	Report(ctx context.Context, r protocol.BootReport) error
}

type Executor struct {
	Host                   Host
	Reporter               Reporter
	HTTP                   *http.Client
	Logf                   func(format string, args ...any)
	Sys, Dev, EFIVars, RAM string
	UUID, Code             string
	MaxImage               int64
	EraseBudget            time.Duration
	RebootDelay            time.Duration
	Timeouts               map[string]time.Duration
	Now                    func() time.Time

	wiped bool
	esp   *installedESP
}

type installedESP struct {
	disk Disk
	Partition
}

func (e *Executor) logf(format string, args ...any) {
	if e.Logf != nil {
		e.Logf(format, args...)
	}
}

func (e *Executor) now() time.Time {
	if e.Now != nil {
		return e.Now()
	}
	return time.Now()
}

var StepTimeouts = map[string]time.Duration{
	protocol.StepWipe:     300 * time.Second,
	protocol.StepInstall:  900 * time.Second,
	protocol.StepNextBoot: 120 * time.Second,
	protocol.StepReboot:   120 * time.Second,
}

const RetireWipeTimeout = 900 * time.Second

func (e *Executor) timeout(step string, r protocol.BootRun) time.Duration {
	if d, ok := e.Timeouts[step]; ok {
		return d
	}
	if step == protocol.StepWipe && r.Retire {
		return RetireWipeTimeout
	}
	return StepTimeouts[step]
}

type stepFunc func(ctx context.Context, r protocol.BootRun) (string, error)

func (e *Executor) Run(ctx context.Context, r protocol.BootRun) error {
	steps := []struct {
		name string
		fn   stepFunc
	}{
		{protocol.StepWipe, e.wipe},
		{protocol.StepInstall, e.install},
		{protocol.StepNextBoot, e.nextBoot},
		{protocol.StepReboot, e.announceReboot},
	}
	for i, s := range steps {
		if err := e.report(ctx, r, s.name, protocol.PhaseStarted, ""); err != nil {
			return fmt.Errorf("fleetd did not take %s's start, so the run stops before it: %w", s.name, err)
		}
		e.logf("%s: started", s.name)
		var what string
		var err error
		if i == 0 {
			err = preflight(r, e.Code)
		}
		if err == nil {
			sctx, cancel := context.WithTimeout(ctx, e.timeout(s.name, r))
			what, err = s.fn(sctx, r)
			cancel()
		}
		if err != nil {
			e.logf("%s: FAILED: %v", s.name, err)
			if rerr := e.report(ctx, r, s.name, protocol.PhaseFailed, err.Error()); rerr != nil {
				return fmt.Errorf("%s: %w; fleetd did not take the failure: %v", s.name, err, rerr)
			}
			return fmt.Errorf("%s: %w", s.name, err)
		}
		e.logf("%s: %s", s.name, what)
		if err := e.report(ctx, r, s.name, protocol.PhaseSucceeded, what); err != nil {
			return fmt.Errorf("fleetd did not take %s's outcome, so the run stops after it: %w", s.name, err)
		}
	}
	return e.reboot(r)
}

func (e *Executor) report(ctx context.Context, r protocol.BootRun, step, phase, detail string) error {
	if e.Reporter == nil {
		return errors.New("no reporter")
	}
	if len(detail) > 2000 {
		detail = detail[:2000]
	}
	err := e.Reporter.Report(ctx, protocol.BootReport{Run: r.Run, Step: step, Phase: phase, Detail: detail})
	if err != nil {
		e.logf("%s %s: fleetd did not take the report: %v", step, phase, err)
	}
	return err
}

func (e *Executor) announceReboot(_ context.Context, r protocol.BootRun) (string, error) {
	if r.Retire {
		return fmt.Sprintf("powering off in %s", e.RebootDelay), nil
	}
	return fmt.Sprintf("rebooting in %s", e.RebootDelay), nil
}

func (e *Executor) reboot(r protocol.BootRun) error {
	time.Sleep(e.RebootDelay)
	e.Host.Sync()
	return e.Host.Reboot(r.Retire)
}
