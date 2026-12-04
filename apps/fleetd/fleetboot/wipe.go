package fleetboot

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jonpulsifer/infra/apps/fleetd/protocol"
)

const probeVariable = "FleetWriteProbe-7e1ab0f1-0000-4000-8000-0000000000aa"

const mib = 1 << 20

func (e *Executor) wipe(ctx context.Context, r protocol.BootRun) (string, error) {
	if !r.Wipe {
		return "nothing wiped this run", nil
	}
	started := e.now()
	d, err := e.checkDisk(r.Disk, r.DiskSerial, "nothing wiped")
	if err != nil {
		return "", err
	}
	if r.Install {
		if err := e.probeEFIVars(); err != nil {
			return "", err
		}
	}
	parts, err := e.partitions(d)
	if err != nil {
		return "", fmt.Errorf("list %s's partitions: %v; nothing wiped", d.Path, err)
	}
	size, err := diskSize(d.Path)
	if err != nil {
		return "", fmt.Errorf("size %s: %v; nothing wiped", d.Path, err)
	}
	var samples []int64
	if r.Retire {
		samples = planSamples(size, parts)
	}
	e.logf("wiping every partition of %s", d.Path)
	for _, p := range parts {
		dev := filepath.Join(e.Dev, p.Name)
		if out, err := e.Host.Run(ctx, "wipefs", "--all", "--force", dev); err != nil {
			return "", fmt.Errorf("wipefs %s: %v %s", dev, err, strings.TrimSpace(string(out)))
		}
		_ = zeroAt(dev, 0, 16*mib)
	}
	for _, c := range [][]string{{"wipefs", "--all", "--force", d.Path}, {"sgdisk", "--zap-all", d.Path}} {
		if out, err := e.Host.Run(ctx, c[0], c[1:]...); err != nil {
			return "", fmt.Errorf("%s %s: %v %s", c[0], d.Path, err, strings.TrimSpace(string(out)))
		}
	}
	if err := zeroAt(d.Path, 0, mib); err != nil {
		return "", err
	}
	if err := zeroAt(d.Path, size-mib, mib); err != nil {
		return "", err
	}
	if r.Retire {
		deadline := started.Add(e.EraseBudget)
		if err := e.erase(ctx, d, size, samples, deadline); err != nil {
			return "", fmt.Errorf("%s could not be erased (%v); the retirement stops with the disk partly erased", d.Path, err)
		}
	}
	_, _ = e.Host.Run(ctx, "blockdev", "--rereadpt", d.Path)
	out, err := e.Host.Run(ctx, "blkid", "-p", d.Path)
	switch code := exitCode(err); {
	case err == nil:
		return "", fmt.Errorf("%s still has a signature: %s", d.Path, strings.TrimSpace(string(out)))
	case code != 2:
		return "", fmt.Errorf("blkid could not check %s for a signature (%v): %s", d.Path, err, strings.TrimSpace(string(out)))
	}
	e.wiped = true
	return "wiped " + d.Path, nil
}

func zeroAt(path string, offset, length int64) error {
	f, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	zero := make([]byte, mib)
	for done := int64(0); done < length; {
		n := min(int64(len(zero)), length-done)
		if _, err := f.WriteAt(zero[:n], offset+done); err != nil {
			return fmt.Errorf("zero %s at %d: %w", path, offset+done, err)
		}
		done += n
	}
	return f.Sync()
}

func (e *Executor) probeEFIVars() error {
	if err := e.mountEFIVars(); err != nil {
		return fmt.Errorf("%v; nothing wiped", err)
	}
	probe := filepath.Join(e.EFIVars, probeVariable)
	data := append([]byte{7, 0, 0, 0}, make([]byte, 1024)...)
	if err := os.WriteFile(probe, data, 0o644); err != nil {
		_ = os.Remove(probe)
		return fmt.Errorf("the firmware refuses to store EFI variables (%v); nothing wiped", err)
	}
	_ = e.Host.ClearImmutable(probe)
	if err := os.Remove(probe); err != nil {
		return fmt.Errorf("the probe variable %s cannot be removed (%v); nothing wiped", probe, err)
	}
	return nil
}

func (e *Executor) mountEFIVars() error {
	if !e.Host.IsMountpoint(e.EFIVars) {
		if err := e.Host.Mount("efivarfs", e.EFIVars, "efivarfs", ""); err != nil {
			return fmt.Errorf("efivarfs did not mount (%v)", err)
		}
	}
	if err := e.Host.Remount(e.EFIVars); err != nil {
		return fmt.Errorf("efivarfs stays read-only (%v)", err)
	}
	return nil
}

func exitCode(err error) int {
	var x interface{ ExitCode() int }
	if errors.As(err, &x) {
		return x.ExitCode()
	}
	return -1
}

func (e *Executor) remaining(deadline time.Time) time.Duration { return deadline.Sub(e.now()) }
