package fleet

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"
)

const StopsAnnotation = "lolwtf.ca/stops"

const SupersedesAnnotation = "lolwtf.ca/supersedes"

const AttemptAnnotation = "lolwtf.ca/attempt"

const (
	jobCompleted = "Completed"
	jobFailed    = "Failed"
)

func netbootJob(workflow string) string { return "netboot-" + workflow }

func stopJob(run string) string { return "stop-" + run }

func (c Config) StopJob(d Device, run string) Object {
	return Object{
		"apiVersion": JobResource.apiVersion(),
		"kind":       JobResource.Kind,
		"metadata": map[string]any{
			"name":        stopJob(run),
			"labels":      labels(d, nil),
			"annotations": map[string]any{StopsAnnotation: run},
		},
		"spec": map[string]any{
			"machineRef": map[string]any{"name": d.Name, "namespace": c.Namespace},
			"tasks":      []any{map[string]any{"powerAction": "off"}},
		},
	}
}

func jobTasks(job Object) int {
	spec, _ := job["spec"].(map[string]any)
	tasks, _ := spec["tasks"].([]any)
	return len(tasks)
}

func (r *Reconciler) bmcJob(ctx context.Context, name string) (outcome, why string, err error) {
	job, err := r.Kube.Get(ctx, JobResource, name)
	if err != nil {
		return "", "", err
	}
	if s, _, _, _ := job.Condition(jobCompleted); s == "True" {
		return jobCompleted, "", nil
	}
	s, why, _, _ := job.Condition(jobFailed)
	if s != "True" {
		return "", "", nil
	}
	for i := range jobTasks(job) {
		task, err := r.Kube.Get(ctx, TaskResource, fmt.Sprintf("%s-task-%d", name, i))
		if errors.Is(err, ErrNotFound) {
			continue
		}
		if err != nil {
			return "", "", err
		}
		if s, m, _, _ := task.Condition(jobFailed); s == "True" && m != "" {
			return jobFailed, strings.Join(strings.Fields(m), " "), nil
		}
	}
	return jobFailed, why, nil
}

func (r *Reconciler) stopMachine(ctx context.Context, d Device, run, reason string) (outcome, why string, err error) {
	if r.Config.NativeBMC() {
		return r.stopNative(ctx, d, run, reason)
	}
	name := stopJob(run)
	outcome, why, err = r.bmcJob(ctx, name)
	if errors.Is(err, ErrNotFound) {
		if err := r.Kube.Create(ctx, JobResource, r.Config.StopJob(d, run)); err != nil && !errors.Is(err, ErrConflict) {
			return "", "", fmt.Errorf("create Job %s: %w", name, err)
		}
		Audit("fleet.bmc", r.Config.Site, d, run, reason)
		outcome, why, err = r.bmcJob(ctx, name)
	}
	deadline := time.Now().Add(r.Config.BMCJobWait)
	for err == nil && outcome == "" && time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			return "", "", ctx.Err()
		case <-time.After(time.Second):
		}
		outcome, why, err = r.bmcJob(ctx, name)
	}
	if err != nil {
		return "", "", fmt.Errorf("read Job %s: %w", name, err)
	}
	return outcome, why, nil
}

func (r *Reconciler) deleteJob(ctx context.Context, job Object) error {
	var errs []error
	for i := range jobTasks(job) {
		errs = append(errs, r.Kube.Delete(ctx, TaskResource, fmt.Sprintf("%s-task-%d", job.Name(), i)))
	}
	errs = append(errs, r.Kube.Delete(ctx, JobResource, job.Name()))
	return errors.Join(errs...)
}

func (r *Reconciler) pruneJobs(ctx context.Context) error {
	jobs, err := r.Kube.List(ctx, JobResource, ManagedLabel+"="+FieldManager)
	if err != nil {
		return fmt.Errorf("list Jobs: %w", err)
	}
	var errs []error
	for _, job := range jobs {
		if run := job.Annotations()[StopsAnnotation]; run != "" {
			wf, err := r.Kube.Get(ctx, WorkflowResource, run)
			if err == nil && !Finished(wf.State()) {
				continue
			}
			if err != nil && !errors.Is(err, ErrNotFound) {
				errs = append(errs, err)
				continue
			}
		}
		if err := r.deleteJob(ctx, job); err != nil {
			errs = append(errs, fmt.Errorf("delete Job %s: %w", job.Name(), err))
		}
	}
	return errors.Join(errs...)
}

func (r *Reconciler) bootJobFailure(ctx context.Context, wf Object) (string, bool, error) {
	if name, _, _ := wf.FailedAction(); name != "" {
		return "", false, nil
	}
	var cond string
	for _, kind := range []string{"BootJobFailed", "BootJobSetupFailed"} {
		if _, m, _, ok := wf.Condition(kind); ok {
			cond = m
			break
		}
	}
	if cond == "" {
		return "", false, nil
	}
	job := netbootJob(wf.Name())
	outcome, why, err := r.bmcJob(ctx, job)
	switch {
	case errors.Is(err, ErrNotFound):
		return fmt.Sprintf("its BMC job %s does not exist, and Tinkerbell says %q", job, cond), true, nil
	case err != nil:
		return "", false, fmt.Errorf("read Job %s: %w", job, err)
	case outcome == jobFailed && why != "":
		return fmt.Sprintf("its BMC job %s failed: %s", job, why), true, nil
	}
	log.Printf("Workflow %s: boot job %s is %q, and Tinkerbell says %q", wf.Name(), job, outcome, cond)
	return fmt.Sprintf("its BMC job %s failed, and Tinkerbell says %q", job, cond), true, nil
}

func endedAt(wf Object) time.Time {
	for _, kind := range []string{"BootJobFailed", "BootJobSetupFailed"} {
		if _, _, at, ok := wf.Condition(kind); ok && !at.IsZero() {
			return at
		}
	}
	if at, err := time.Parse(time.RFC3339, wf.Annotations()[EndedJournaledAnnotation]); err == nil {
		return at
	}
	return wf.Created()
}

func attempt(wf Object) int {
	n := 0
	fmt.Sscan(wf.Annotations()[AttemptAnnotation], &n)
	return max(n, 1)
}

const (
	retryFirst = 5 * time.Minute
	retryMax   = 4 * time.Hour
)

func retryAt(wf Object) time.Time { return backoff(attempt(wf), endedAt(wf)) }

func backoff(attempt int, ended time.Time) time.Time {
	wait := retryFirst
	for range attempt - 1 {
		if wait *= 2; wait >= retryMax {
			wait = retryMax
			break
		}
	}
	return ended.Add(wait)
}

const PowerOffWait = 15 * time.Minute

const PowerWaitAnnotation = "lolwtf.ca/power-wait-started-at"

func machinePower(m Object) string {
	st, _ := m["status"].(map[string]any)
	p, _ := st["powerState"].(string)
	return strings.ToLower(p)
}

func (r *Reconciler) corroborated(ctx context.Context, d Device, wf Object) (bool, error) {
	power, source, check := "", "Machine status.powerState", "its Machine "+d.Name
	if r.Config.NativeBMC() {
		power, source, check = r.nativePower(ctx, d), "read from the BMC", "its BMC at "+d.BMCAddress
	} else {
		m, err := r.Kube.Get(ctx, MachineResource, d.Name)
		if err != nil && !errors.Is(err, ErrNotFound) {
			return false, fmt.Errorf("read Machine %s: %w", d.Name, err)
		}
		power = machinePower(m)
	}
	if power == "off" {
		return true, nil
	}
	report := "reports the machine " + power
	if power == "" {
		report = "has not reported the machine's power state"
	}
	started, err := r.powerWaitStart(ctx, wf)
	if err != nil {
		return false, err
	}
	why := fmt.Sprintf("fleetd: Workflow %s reported success, and the BMC %s (%s); fleetd waits for the power-off before it takes the node out of the cluster", wf.Name(), report, source)
	if err := r.journalOnce(ctx, "power-waits/"+wf.Name(), d, "info", why); err != nil {
		return false, err
	}
	if r.Now().Sub(started) >= PowerOffWait {
		why := fmt.Sprintf("fleetd: Workflow %s reported success, and the BMC has not reported %s off for %s (it %s). The success may not be the agent's: the device stays decommissioning, and fleetd keeps reading the BMC. Check the machine and %s; power it off by hand, or move the device to offline after you have wiped it", wf.Name(), d.Name, PowerOffWait, strings.TrimPrefix(report, "reports "), check)
		return false, r.journalOnce(ctx, "power-gaveup/"+wf.Name(), d, "danger", why)
	}
	return false, nil
}

func (r *Reconciler) powerWaitStart(ctx context.Context, wf Object) (time.Time, error) {
	now := r.Now().UTC().Truncate(time.Second)
	if r.Config.NativeBMC() {
		run, _, err := r.Runs.Get(wf.Name())
		if err != nil {
			return now, err
		}
		if !run.PowerWaitStartedAt.IsZero() {
			return run.PowerWaitStartedAt, nil
		}
		if run.Node == "" {
			run.Node, run.Action = wf.Labels()[NodeLabel], wf.Labels()[ActionLabel]
		}
		run.PowerWaitStartedAt = now
		return now, r.Runs.Put(wf.Name(), run)
	}
	if started, err := time.Parse(time.RFC3339, wf.Annotations()[PowerWaitAnnotation]); err == nil {
		return started, nil
	}
	err := r.Kube.Annotate(ctx, WorkflowResource, wf.Name(), map[string]string{PowerWaitAnnotation: now.Format(time.RFC3339)})
	if err != nil && !errors.Is(err, ErrNotFound) {
		return now, fmt.Errorf("mark the power-off wait on %s: %w", wf.Name(), err)
	}
	return now, nil
}
