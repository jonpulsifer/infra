package fleet

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/jonpulsifer/infra/apps/fleetd/netbox"
)

func portMismatch(port int, want int, name string) string {
	if port == 0 {
		return fmt.Sprintf("its intake pass attested no switch port, and %s expects port %d", name, want)
	}
	return fmt.Sprintf("on port %d, expected %d (%s)", port, want, name)
}

func (r *Reconciler) where(ctx context.Context, d Device, since time.Time) (int, string) {
	a := d.Attested
	switch {
	case a.At.IsZero() || a.Switch == "" || a.Port == "":
		return 0, "the verifier recorded no attested switch port"
	case a.At.Before(since):
		return 0, fmt.Sprintf("the attested switch port is from %s, before %s", a.At.UTC().Format(time.RFC3339), since.UTC().Format(time.RFC3339))
	}
	port, ok := portNumber(a.Port)
	if !ok {
		return 0, fmt.Sprintf("the attested port %s of %s is no Port <n>", netbox.Plain(a.Port), netbox.Plain(a.Switch))
	}
	switches, err := r.NetBox.Switches(ctx, r.Config.Site)
	if err != nil {
		return 0, "NetBox's switches: " + err.Error()
	}
	for _, sw := range switches {
		if sw.MACs[a.Switch] {
			return port, ""
		}
	}
	return 0, fmt.Sprintf("the attested port %d is on %s, which no NetBox switch has", port, netbox.Plain(a.Switch))
}

func (r *Reconciler) Admit(ctx context.Context, req RenderRequest) error {
	if r.Installer == nil {
		return unavailable("the fleet has no installer")
	}
	if err := r.lock(ctx); err != nil {
		return unavailable("waiting for the reconcile pass: %v", err)
	}
	defer r.unlock()
	d, err := r.NetBox.BySerial(ctx, r.Config.Site, req.Serial)
	if errors.Is(err, ErrNoDevice) {
		return conflict("NetBox has no %s node with that serial", r.Config.Site)
	}
	if err != nil {
		return unavailable("NetBox: %v", err)
	}
	if d.Status != "planned" {
		return conflict("%s is %s; only a planned device installs", d.Name, d.Status)
	}
	if err := r.checkDeclared(ctx, d); err != nil {
		return err
	}
	if !r.provisionRunning(ctx, d) {
		if why := r.provisionWhy(d); why != "" {
			Audit("fleet.autoprovision", r.Config.Site, d, d.LastWorkflow, "skipped: "+why)
			if err := r.hookosAfterSuccess(ctx, d, req.UUID); err != nil {
				log.Printf("fleet.hookos-after-success: %s: %v", d.Name, err)
			}
			return conflict("no provision: %s", why)
		}
		if d.MAC == "" || d.Disk == "" {
			return conflict("%s needs a primary MAC on an interface and install_disk", d.Name)
		}
		if r.Config.WillInstall(d) {
			if err := r.Installer.Ready(ctx, d); err != nil {
				return err
			}
		}
		workflows, err := r.nodeWorkflows(ctx, d)
		if err != nil {
			return unavailable("%v", err)
		}
		name, err := r.start(ctx, d, "provision", workflows, true)
		if err != nil {
			return unavailable("%v", err)
		}
		if !strings.HasPrefix(name, "provision-"+d.Name+"-") {
			return conflict("Workflow %s, which is no provision, is still running", name)
		}
		if d.DesiredAction != "provision" {
			r.Metrics.AutoProvisioned.Add(1)
			Audit("fleet.autoprovision", r.Config.Site, d, name, "provision")
		}
	}
	return r.Installer.Render(ctx, req)
}

func (r *Reconciler) hookosAfterSuccess(ctx context.Context, d Device, uuid string) error {
	if d.DesiredAction != "none" || !strings.HasPrefix(d.LastWorkflow, "provision-"+d.Name+"-") {
		return nil
	}
	if _, unread := r.Installer.Configs.Holds(uuid); !unread {
		return nil
	}
	wf, err := r.Kube.Get(ctx, WorkflowResource, d.LastWorkflow)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if strings.TrimPrefix(wf.State(), "STATE_") != "SUCCESS" {
		return nil
	}
	if _, done := wf.Annotations()[HookOSAfterAnnotation]; done {
		return nil
	}
	why := fmt.Sprintf("fleetd: the node booted %[2]s and attested after Workflow %[1]s succeeded, so its firmware did not boot the installed disk. Check its boot order (PXE first sends it back to %[2]s) and its console, then fix the order or set desired_action to provision to run it again", wf.Name(), bootImage(wf))
	if err := r.journalOnce(ctx, "hookos-after/"+wf.Name(), d, "warning", why); err != nil {
		return err
	}
	err = r.Kube.Annotate(ctx, WorkflowResource, wf.Name(), map[string]string{HookOSAfterAnnotation: r.Now().UTC().Format(time.RFC3339)})
	if err != nil && !errors.Is(err, ErrNotFound) {
		return fmt.Errorf("annotate %s: %w", wf.Name(), err)
	}
	r.Metrics.HookOSAfter.Add(1)
	Audit("fleet.workflow", r.Config.Site, d, wf.Name(), "node booted HookOS after SUCCESS")
	return nil
}

func (r *Reconciler) Expected(ctx context.Context, serial string) (bool, error) {
	d, err := r.NetBox.BySerial(ctx, r.Config.Site, serial)
	if errors.Is(err, ErrNoDevice) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if d.Status == "planned" {
		return true, nil
	}
	if d.LastWorkflow == "" {
		return false, nil
	}
	wf, err := r.Kube.Get(ctx, WorkflowResource, d.LastWorkflow)
	if errors.Is(err, ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return !Finished(wf.State()), nil
}

func (r *Reconciler) provisionRunning(ctx context.Context, d Device) bool {
	if !strings.HasPrefix(d.LastWorkflow, "provision-"+d.Name+"-") {
		return false
	}
	wf, err := r.Kube.Get(ctx, WorkflowResource, d.LastWorkflow)
	return err == nil && !Finished(wf.State())
}

func (r *Reconciler) provisionWhy(d Device) string {
	switch {
	case d.DesiredAction == "provision":
		return ""
	case d.DesiredAction != "none":
		return fmt.Sprintf("desired_action is %s", d.DesiredAction)
	case d.LastWorkflow != "":
		return fmt.Sprintf("its last run is %s; the owner sets desired_action to provision", d.LastWorkflow)
	case !r.Config.AutoProvision:
		return "FLEET_AUTO_PROVISION is off"
	case r.Config.IsControlPlane(d.Class):
		return "a control plane; the owner sets desired_action to provision by hand"
	case !r.Config.WillInstall(d):
		return "its class installs nothing here; the owner sets desired_action to provision"
	}
	return ""
}

func missing(d Device) []string {
	var m []string
	for _, f := range []struct {
		name string
		ok   bool
	}{
		{"class", d.Class != ""},
		{"install_disk", d.Disk != ""},
		{"install_disk_serial", d.DiskSerial != ""},
		{"bmc_type", d.BMCType != ""},
		{"tpm_version", d.TPM != ""},
		{"amt", d.AMT != nil},
		{"secure_boot_expected", d.SecureBootExpected != nil},
		{"expected_port", d.ExpectedPort != 0},
		{"primary_ip4", d.Address != ""},
	} {
		if !f.ok {
			m = append(m, f.name)
		}
	}
	return m
}

func (r *Reconciler) checkDeclared(ctx context.Context, d Device) error {
	why := ""
	if m := missing(d); len(m) > 0 {
		why = fmt.Sprintf("%s lacks %s; apply terraform/netbox/folly", d.Name, strings.Join(m, ", "))
	} else if _, ok := r.Config.Classes[d.Class]; !ok {
		why = fmt.Sprintf("%s's class %q is not in the class table", d.Name, d.Class)
	} else if port, _ := r.where(ctx, d, r.Now().Add(-AttestedPortTTL)); d.ExpectedPort != port {
		why = portMismatch(port, d.ExpectedPort, d.Name)
	}
	if why == "" {
		return nil
	}
	Audit("fleet.bind", r.Config.Site, d, d.LastWorkflow, "refused: "+why)
	if err := r.journalOnce(ctx, "bind-refused/"+d.MAC+"/"+why, d, "warning", "fleetd: the device is not provisioned: "+why); err != nil {
		return unavailable("journal: %v", err)
	}
	return conflict("%s", why)
}
