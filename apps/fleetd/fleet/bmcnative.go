package fleet

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strconv"
	"time"

	"github.com/jonpulsifer/infra/apps/fleetd/bmc"
)

var errBootFailed = errors.New("the BMC did not netboot the machine")

var errNetbootPending = errors.New("the netboot waits for the machine to go off")

func deferred(err error) bool {
	return errors.Is(err, errBootFailed) || errors.Is(err, errNetbootPending)
}

const powerOffTimeout = 10 * time.Minute

func (r *Reconciler) netboots(d Device, hookos bool) bool {
	return r.Config.NativeBMC() && !hookos && d.HasBMC()
}

func (r *Reconciler) openBMC(d Device) (bmc.BMC, error) {
	if r.BMC == nil {
		return nil, errors.New("fleetd has no BMC driver")
	}
	return r.BMC(d)
}

func (r *Reconciler) resumable(run Run, action string) bool {
	return run.Action == action && run.pending() && r.Now().Sub(run.BootedAt) <= powerOffTimeout+2*r.Config.Interval
}

func (r *Reconciler) netbootMachine(ctx context.Context, d Device, name string, run Run) error {
	if err := r.allowNetbootNow(d); err != nil {
		return fmt.Errorf("give %s its boot file before the netboot: %w", d.Name, err)
	}
	b, err := r.openBMC(d)
	if err != nil {
		return fmt.Errorf("open the BMC of %s: %w", d.Name, err)
	}
	fresh := !run.BootOffRequested
	if err := r.Runs.Put(name, run); err != nil {
		return fmt.Errorf("record the netboot of %s: %w", name, err)
	}
	if fresh {
		Audit("fleet.bmc", r.Config.Site, d, name, "netboot: power off, next boot PXE, power on")
		if err := b.PowerOff(ctx); err != nil {
			return r.netbootFailed(ctx, d, name, run, "power off: "+err.Error())
		}
		run.BootOffRequested = true
		if err := r.Runs.Put(name, run); err != nil {
			return fmt.Errorf("record the netboot of %s: %w", name, err)
		}
	}
	if off, why := r.waitOff(ctx, b, time.Now().Add(r.Config.BMCJobWait)); !off {
		switch {
		case ctx.Err() != nil:
			return ctx.Err()
		case r.Now().Sub(run.BootedAt) >= powerOffTimeout:
			return r.netbootFailed(ctx, d, name, run, fmt.Sprintf("the machine was not off %s after the power-off (%s)", powerOffTimeout, why))
		}
		why := fmt.Sprintf("fleetd: %s (%s) waits for the BMC to report the machine off before it network-boots it (%s); it fails at %s", name, run.Action, why, timestamp(run.BootedAt.Add(powerOffTimeout)))
		if err := r.journalOnce(ctx, "netboot-waits/"+name, d, "info", why); err != nil {
			return err
		}
		return errNetbootPending
	}
	if err := b.PXEOnce(ctx); err != nil {
		return r.netbootFailed(ctx, d, name, run, "set the next boot to PXE: "+err.Error())
	}
	if err := b.PowerOn(ctx); err != nil {
		return r.netbootFailed(ctx, d, name, run, "power on: "+err.Error())
	}
	run.Booted = true
	if err := r.Runs.Put(name, run); err != nil {
		return fmt.Errorf("record the netboot of %s: %w", name, err)
	}
	return nil
}

func (r *Reconciler) netbootFailed(ctx context.Context, d Device, name string, run Run, why string) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	run.BootFailed = why
	if err := r.Runs.Put(name, run); err != nil {
		return fmt.Errorf("record the failed netboot of %s: %w", name, err)
	}
	return r.recordBootFailure(ctx, d, name, run)
}

func (r *Reconciler) newRun(d Device, action string, annotations map[string]string) Run {
	run := Run{Node: d.Name, Action: action, Supersedes: annotations[SupersedesAnnotation], BootedAt: r.Now().UTC()}
	run.Attempt, _ = strconv.Atoi(annotations[AttemptAnnotation])
	return run
}

func (r *Reconciler) waitOff(ctx context.Context, b bmc.BMC, deadline time.Time) (bool, string) {
	for {
		p, err := b.Power(ctx)
		if err == nil && p == bmc.Off {
			return true, ""
		}
		why := "the BMC reports it " + p
		if err != nil {
			why = "the BMC did not answer: " + err.Error()
		}
		if !time.Now().Before(deadline) {
			return false, why
		}
		select {
		case <-ctx.Done():
			return false, ctx.Err().Error()
		case <-time.After(time.Second):
		}
	}
}

func (r *Reconciler) allowNetbootNow(d Device) error {
	if r.netboot != nil {
		r.netboot[d.Name] = true
	}
	if r.Kea == nil || len(r.devices) == 0 {
		return nil
	}
	netboot := r.lastNetboot
	if netboot == nil {
		netboot = r.Kea.Netbooting()
	}
	merged := map[string]bool{}
	for k, v := range netboot {
		merged[k] = v
	}
	for k, v := range r.netboot {
		merged[k] = v
	}
	merged[d.Name] = true
	return r.Kea.Sync(r.devices, merged)
}

func (r *Reconciler) recordBootFailure(ctx context.Context, d Device, name string, run Run) error {
	if d.LastWorkflow != name {
		kind := "warning"
		why := fmt.Sprintf("fleetd: %s (%s) did not start: the BMC did not network-boot the machine: %s. fleetd created no Workflow, so the run did nothing. Fix the BMC, then set desired_action to run it again", name, run.Action, run.BootFailed)
		if run.Action == ActionRetire {
			kind = "danger"
			why = fmt.Sprintf("fleetd: the retirement %s did not start: the BMC did not network-boot the machine: %s", name, run.BootFailed)
			if run.Supersedes != "" {
				why += fmt.Sprintf(". The BMC had powered the machine off before fleetd deleted Workflow %s, which this retirement superseded, so %s stopped there, and the disk holds what it wrote until then", run.Supersedes, run.Supersedes)
			}
			why += fmt.Sprintf(". The disk is not wiped, so the node still holds its data and its identity, and the device stays decommissioning. fleetd starts the retirement again at %s (attempt %d); fix the BMC", timestamp(backoff(run.attempt(), run.BootedAt)), run.attempt()+1)
		}
		if _, err := r.recordAs(ctx, d, run.Action, name, "", kind, why); err != nil {
			return err
		}
		Audit("fleet.workflow", r.Config.Site, d, name, "ended at its netboot")
	}
	run.Recorded = true
	if err := r.Runs.Put(name, run); err != nil {
		return fmt.Errorf("record %s: %w", name, err)
	}
	return errBootFailed
}

func (r *Reconciler) retryNativeRetire(ctx context.Context, d Device, last string, run Run, workflows []Object) error {
	if r.Now().Before(backoff(run.attempt(), run.BootedAt)) {
		return nil
	}
	if firstUnfinished(workflows) != nil {
		return r.startRetire(ctx, d, workflows)
	}
	if err := r.deleteFinished(ctx, workflows); err != nil {
		return err
	}
	n := run.attempt() + 1
	name, err := r.create(ctx, d, ActionRetire, false, map[string]string{AttemptAnnotation: strconv.Itoa(n)})
	if deferred(err) {
		return nil
	}
	if err != nil {
		return err
	}
	comment := fmt.Sprintf("fleetd: the retirement %s ended at its netboot at %s; fleetd started %s to try again (attempt %d)", last, timestamp(run.BootedAt), name, n)
	_, err = r.record(ctx, d, ActionRetire, name, "", comment)
	return err
}

func (r *Reconciler) stopNative(ctx context.Context, d Device, name, reason string) (string, string, error) {
	run, ok, err := r.Runs.Get(name)
	if err != nil {
		return "", "", err
	}
	if run.Stop != "" {
		return run.Stop, run.StopReason, nil
	}
	if !ok {
		run = Run{Node: d.Name}
	}
	fail := func(why string) (string, string, error) {
		run.Stop, run.StopReason = jobFailed, why
		return jobFailed, why, r.Runs.Put(name, run)
	}
	b, err := r.openBMC(d)
	if err != nil {
		return "", "", fmt.Errorf("open the BMC of %s: %w", d.Name, err)
	}
	if run.StopAt.IsZero() {
		Audit("fleet.bmc", r.Config.Site, d, name, reason)
		if err := b.PowerOff(ctx); err != nil {
			if ctx.Err() != nil {
				return "", "", ctx.Err()
			}
			return fail("power off: " + err.Error())
		}
		run.StopAt = r.Now().UTC()
		if err := r.Runs.Put(name, run); err != nil {
			return "", "", err
		}
	}
	off, why := r.waitOff(ctx, b, time.Now().Add(r.Config.BMCJobWait))
	if off {
		run.Stop = jobCompleted
		return jobCompleted, "", r.Runs.Put(name, run)
	}
	if ctx.Err() != nil {
		return "", "", ctx.Err()
	}
	if r.Now().Sub(run.StopAt) >= powerOffTimeout {
		return fail(fmt.Sprintf("the machine was not off %s after the power-off (%s)", powerOffTimeout, why))
	}
	return "", "", nil
}

func (r *Reconciler) nativePower(ctx context.Context, d Device) string {
	b, err := r.openBMC(d)
	if err == nil {
		var p string
		if p, err = b.Power(ctx); err == nil {
			return p
		}
	}
	log.Printf("%s: read the power state: %v", d.Name, err)
	return ""
}

func (r *Reconciler) stopped(run string) string {
	if r.Config.NativeBMC() {
		return "at fleetd's request"
	}
	return "Rufio Job " + stopJob(run)
}

func (r *Reconciler) refused(run, why string) string {
	if r.Config.NativeBMC() {
		return why
	}
	return fmt.Sprintf("Rufio Job %s failed: %s", stopJob(run), why)
}
