package fleetboot

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

const block = 4096

func planSamples(size int64, parts []part) []int64 {
	var out []int64
	for i := int64(1); i <= 16; i++ {
		out = append(out, size*i/17/block+4096)
	}
	for _, p := range parts {
		if p.Length >= 131072 {
			out = append(out, p.Start/8+8192, (p.Start+p.Length/2)/8, (p.Start+p.Length)/8-256)
		}
	}
	return out
}

type canary struct {
	block int64
	sum   [32]byte
}

var zeroBlockSum = sha256.Sum256(make([]byte, block))

func (e *Executor) flushBufs(ctx context.Context, d Disk) {
	_, _ = e.Host.Run(ctx, "blockdev", "--flushbufs", d.Path)
}

func (e *Executor) writeCanaries(ctx context.Context, d Disk, samples []int64) ([]canary, error) {
	f, err := os.OpenFile(d.Path, os.O_RDWR, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	buf := make([]byte, block)
	for _, s := range samples {
		if _, err := rand.Read(buf); err != nil {
			return nil, err
		}
		if _, err := f.WriteAt(buf, s*block); err != nil {
			return nil, err
		}
	}
	if err := f.Sync(); err != nil {
		return nil, err
	}
	e.flushBufs(ctx, d)
	out := make([]canary, 0, len(samples))
	for _, s := range samples {
		if _, err := f.ReadAt(buf, s*block); err != nil {
			return nil, err
		}
		out = append(out, canary{block: s, sum: sha256.Sum256(buf)})
	}
	return out, nil
}

func (e *Executor) verifyErase(ctx context.Context, d Disk, canaries []canary) (bool, error) {
	e.flushBufs(ctx, d)
	f, err := os.Open(d.Path)
	if err != nil {
		return false, err
	}
	defer f.Close()
	buf := make([]byte, block)
	kept, missing := 0, 0
	for _, c := range canaries {
		if c.sum == zeroBlockSum {
			missing++
			continue
		}
		if _, err := f.ReadAt(buf, c.block*block); err != nil {
			return false, err
		}
		if sha256.Sum256(buf) == c.sum {
			kept++
		}
	}
	e.logf("%d canary blocks written; %d still read as written", len(canaries), kept)
	return len(canaries) > 0 && missing == 0 && kept == 0, nil
}

type eraseMethod struct {
	name string
	run  func(ctx context.Context, d Disk, size int64, deadline time.Time) bool
}

func (e *Executor) erase(ctx context.Context, d Disk, size int64, samples []int64, deadline time.Time) error {
	methods := []eraseMethod{
		{"nvme sanitize", e.nvmeSanitize},
		{"nvme format", e.nvmeFormat},
		{"secure discard", func(ctx context.Context, d Disk, _ int64, deadline time.Time) bool {
			return e.timed(ctx, deadline, "blkdiscard", "--secure", "--force", d.Path)
		}},
		{"discard", func(ctx context.Context, d Disk, _ int64, deadline time.Time) bool {
			return e.timed(ctx, deadline, "blkdiscard", "--force", d.Path)
		}},
		{"overwrite", e.zeroDisk},
	}
	for _, m := range methods {
		if ctx.Err() != nil || e.remaining(deadline) <= 0 {
			return fmt.Errorf("no time is left to erase %s", d.Path)
		}
		canaries, err := e.writeCanaries(ctx, d, samples)
		if err != nil {
			return fmt.Errorf("canary blocks cannot be written to %s: %v", d.Path, err)
		}
		if !m.run(ctx, d, size, deadline) {
			e.logf("%s is unsupported or failed on %s", m.name, d.Path)
			continue
		}
		ok, err := e.verifyErase(ctx, d, canaries)
		if err != nil {
			return err
		}
		if ok {
			e.logf("erased %s by %s", d.Path, m.name)
			return nil
		}
		e.logf("%s ran, but the canary blocks were not erased", m.name)
	}
	return fmt.Errorf("no method erased %s", d.Path)
}

func (e *Executor) timed(ctx context.Context, deadline time.Time, name string, args ...string) bool {
	ctx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	out, err := e.Host.Run(ctx, name, args...)
	if err != nil {
		e.logf("%s: %v %s", name, err, strings.TrimSpace(string(out)))
	}
	return err == nil
}

func nvmeField(out []byte, name string) (int64, bool) {
	s := bufio.NewScanner(bytes.NewReader(out))
	for s.Scan() {
		f := strings.Fields(s.Text())
		if len(f) >= 3 && f[0] == name && f[1] == ":" {
			if v, err := strconv.ParseInt(f[2], 0, 64); err == nil {
				return v, true
			}
		}
	}
	return 0, false
}

func sanitizeStatus(out []byte) (int64, bool) {
	s := bufio.NewScanner(bytes.NewReader(out))
	for s.Scan() {
		if strings.Contains(s.Text(), "(SSTAT)") {
			f := strings.Fields(s.Text())
			if v, err := strconv.ParseInt(f[len(f)-1], 0, 64); err == nil {
				return v, true
			}
		}
	}
	return 0, false
}

func sanitizeAction(sanicap int64) int {
	switch {
	case sanicap&1 != 0:
		return 4
	case sanicap&2 != 0:
		return 2
	}
	return 0
}

func isNVMe(d Disk) bool { return strings.HasPrefix(d.Name, "nvme") }

func (e *Executor) nvmeSanitize(ctx context.Context, d Disk, _ int64, deadline time.Time) bool {
	if !isNVMe(d) {
		return false
	}
	out, err := e.Host.Run(ctx, "nvme", "id-ctrl", d.Path)
	if err != nil {
		return false
	}
	sanicap, _ := nvmeField(out, "sanicap")
	act := sanitizeAction(sanicap)
	if act == 0 {
		return false
	}
	e.logf("nvme sanitize --sanact=%d %s", act, d.Path)
	if !e.timed(ctx, deadline, "nvme", "sanitize", d.Path, fmt.Sprintf("--sanact=%d", act)) {
		return false
	}
	for e.remaining(deadline) > 0 && ctx.Err() == nil {
		log, err := e.Host.Run(ctx, "nvme", "sanitize-log", d.Path)
		if err == nil {
			if st, ok := sanitizeStatus(log); ok {
				switch st & 7 {
				case 1, 4:
					return true
				case 3:
					e.logf("the sanitize failed")
					_, _ = e.Host.Run(ctx, "nvme", "sanitize", d.Path, "--sanact=1")
					return false
				}
			}
		}
		select {
		case <-ctx.Done():
		case <-time.After(2 * time.Second):
		}
	}
	e.logf("the sanitize did not finish before the deadline; the controller goes on with it")
	return false
}

func formatArgs(oacs, fna, flbas int64) (ses, lbaf int64, ok bool) {
	if oacs&2 == 0 {
		return 0, 0, false
	}
	ses = 1
	if fna&4 != 0 {
		ses = 2
	}
	return ses, (flbas & 15) | (((flbas >> 5) & 3) << 4), true
}

func (e *Executor) nvmeFormat(ctx context.Context, d Disk, _ int64, deadline time.Time) bool {
	if !isNVMe(d) {
		return false
	}
	ctrl, err := e.Host.Run(ctx, "nvme", "id-ctrl", d.Path)
	if err != nil {
		return false
	}
	oacs, _ := nvmeField(ctrl, "oacs")
	fna, _ := nvmeField(ctrl, "fna")
	ns, _ := e.Host.Run(ctx, "nvme", "id-ns", d.Path)
	flbas, _ := nvmeField(ns, "flbas")
	ses, lbaf, ok := formatArgs(oacs, fna, flbas)
	if !ok {
		return false
	}
	ms := e.remaining(deadline).Milliseconds()
	e.logf("nvme format --ses=%d --lbaf=%d %s", ses, lbaf, d.Path)
	return e.timed(ctx, deadline, "nvme", "format", d.Path, fmt.Sprintf("--ses=%d", ses), fmt.Sprintf("--lbaf=%d", lbaf), "--force", fmt.Sprintf("--timeout=%d", ms))
}

func (e *Executor) zeroDisk(ctx context.Context, d Disk, size int64, deadline time.Time) bool {
	const chunk = 64 * mib
	var took time.Duration
	for off := int64(0); off < size; {
		if ctx.Err() != nil || e.remaining(deadline) <= 2*took+5*time.Second {
			e.logf("zeroed %d of %d MiB before the deadline; the rest of %s is not erased", off/mib, size/mib, d.Path)
			return false
		}
		n := min(chunk, size-off)
		t0 := e.now()
		if out, err := e.Host.Run(ctx, "blkdiscard", "--zeroout", "--force", "--offset", strconv.FormatInt(off, 10), "--length", strconv.FormatInt(n, 10), d.Path); err != nil {
			e.logf("blkdiscard --zeroout: %v %s", err, strings.TrimSpace(string(out)))
			return false
		}
		took = e.now().Sub(t0)
		off += n
	}
	return true
}
