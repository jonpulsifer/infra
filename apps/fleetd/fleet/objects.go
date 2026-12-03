package fleet

import (
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/jonpulsifer/infra/apps/fleetd/classes"
)

const (
	NodeLabel   = "lolwtf.ca/node"
	ActionLabel = "lolwtf.ca/action"
)

const OverdueAnnotation = "lolwtf.ca/overdue-at"

const EndedJournaledAnnotation = "lolwtf.ca/ended-journaled"

const HookOSAfterAnnotation = "lolwtf.ca/hookos-after-journaled"

const TemplateGlobalTimeout = 1800 * time.Second

const ActionRetire = "retire"

type Action struct {
	Attest, Wipe, Retire bool
	Status               string
}

var Actions = map[string]Action{
	"provision":  {Attest: true, Wipe: true, Status: "planned"},
	"attest":     {Attest: true},
	"wipe":       {Wipe: true, Status: "planned"},
	ActionRetire: {Wipe: true, Retire: true},
}

var diskSerialPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

func unidentified(d Device, action string) string {
	if !Actions[action].Wipe {
		return ""
	}
	if d.DiskSerial == "" {
		return fmt.Sprintf("%s declares no install_disk_serial, so a %s run cannot tell its install disk from another; add disk_serial to its nodes-file entry and apply terraform/netbox/folly", d.Name, action)
	}
	if !diskSerialPattern.MatchString(d.DiskSerial) {
		return fmt.Sprintf("%s's install_disk_serial %q is malformed", d.Name, d.DiskSerial)
	}
	return ""
}

func labels(d Device, extra map[string]string) map[string]any {
	l := map[string]any{ManagedLabel: FieldManager, NodeLabel: d.Name}
	for k, v := range extra {
		l[k] = v
	}
	return l
}

func (c Config) Hardware(d Device, netboot bool) Object {
	spec := map[string]any{
		"disks": []any{map[string]any{"device": d.Disk}},
		"interfaces": []any{map[string]any{
			"dhcp": map[string]any{
				"mac":      d.MAC,
				"hostname": d.Name,
				"arch":     "x86_64",
				"uefi":     true,
			},
			"netboot": map[string]any{
				"allowPXE":      netboot,
				"allowWorkflow": netboot,
				"ipxe": map[string]any{
					"contents": fmt.Sprintf("#!ipxe\nimgfree\nchain --autofree %s %s\n", c.HookOSURL, c.HookOSCmdline),
				},
			},
		}},
	}
	if d.HasBMC() && !c.NativeBMC() {
		spec["bmcRef"] = map[string]any{"apiGroup": "bmc.tinkerbell.org", "kind": "Machine", "name": d.Name}
	}
	return Object{
		"apiVersion": HardwareResource.apiVersion(),
		"kind":       HardwareResource.Kind,
		"metadata":   map[string]any{"name": d.Name, "labels": labels(d, nil)},
		"spec":       spec,
	}
}

func (c Config) Machine(d Device) (Object, error) {
	secret, ok := c.BMCSecrets[d.BMCType]
	if !ok {
		return nil, fmt.Errorf("no Secret is configured for bmc_type %q", d.BMCType)
	}
	conn := map[string]any{
		"host":          d.BMCAddress,
		"insecureTLS":   false,
		"authSecretRef": map[string]any{"name": secret, "namespace": c.Namespace},
	}
	switch d.BMCType {
	case "amt":
		conn["providerOptions"] = map[string]any{
			"preferredOrder": []any{"IntelAMT"},
			"intelAMT":       map[string]any{"hostScheme": "http", "port": c.AMTPort},
		}
	default:
		return nil, fmt.Errorf("bmc_type %q has no Rufio provider here", d.BMCType)
	}
	return Object{
		"apiVersion": MachineResource.apiVersion(),
		"kind":       MachineResource.Kind,
		"metadata":   map[string]any{"name": d.Name, "labels": labels(d, nil)},
		"spec":       map[string]any{"connection": conn},
	}, nil
}

func WorkflowName(action, node string, now time.Time) string {
	return fmt.Sprintf("%s-%s-%d", action, node, now.Unix())
}

func isRetireWorkflow(name, node string) bool {
	return strings.HasPrefix(name, ActionRetire+"-"+node+"-")
}

func SkipsAttest(d Device) bool {
	return d.TPM == "1.2" || d.Class == "worker-g2"
}

func (c Config) Installer(d Device, action string) string {
	if !c.mayInstall(d, action) {
		return ""
	}
	return c.Installs[d.Class]
}

func (c Config) InstallsImage(d Device, action string) bool {
	return c.mayInstall(d, action) && c.ImageInstalls[d.Class]
}

func (c Config) WillInstall(d Device) bool {
	return c.Installer(d, "provision") != "" || c.InstallsImage(d, "provision")
}

func (c Config) mayInstall(d Device, action string) bool {
	if action != "provision" || SkipsAttest(d) {
		return false
	}
	if c.Bootstrap != "" && d.Address == c.Bootstrap {
		return false
	}
	if c.IsControlPlane(d.Class) && d.Address == "" {
		return false
	}
	return true
}

const ControlPlaneClass = "controlplane"

func (c Config) IsControlPlane(class string) bool {
	return class == ControlPlaneClass || c.ControlPlaneClasses[class]
}

func (c Config) Workflow(d Device, action string, now time.Time, hookos bool) (Object, error) {
	class, ok := c.Classes[d.Class]
	if !ok {
		return nil, fmt.Errorf("%s's class %q is not in the class table", d.Name, d.Class)
	}
	if why := unidentified(d, action); why != "" {
		return nil, errors.New(why)
	}
	a := Actions[action]
	installer := c.Installer(d, action)
	serial := d.DiskSerial
	if !diskSerialPattern.MatchString(serial) {
		serial = ""
	}
	hm := map[string]any{
		"attest":              fmt.Sprint(a.Attest && !SkipsAttest(d)),
		"wipe":                fmt.Sprint(a.Wipe),
		"retire":              fmt.Sprint(a.Retire),
		"install":             fmt.Sprint(installer != ""),
		"installer_image":     installer,
		"install_disk_serial": serial,
	}
	if classes.ImagePayload(class.PayloadKind) {
		hm["install"] = fmt.Sprint(c.InstallsImage(d, action))
		hm["installer_image"] = ""
		hm["image_url"] = class.Image
		hm["image_digest"] = class.ImageDigest
		hm["image_format"] = class.ImageFormat
		hm["payload_kind"] = class.PayloadKind
		hm["os"] = class.OS
		hm["seed_url"] = c.SeedURL
	}
	spec := map[string]any{
		"templateRef": class.Template,
		"hardwareRef": d.Name,
		"hardwareMap": hm,
	}
	boot := map[string]any{"toggleAllowNetboot": false}
	if !hookos && !d.ManualBoot() && !c.NativeBMC() {
		boot["bootMode"] = "netboot"
	}
	spec["bootOptions"] = boot
	meta := map[string]any{
		"name":   WorkflowName(action, d.Name, now),
		"labels": labels(d, map[string]string{ActionLabel: action}),
	}
	return Object{
		"apiVersion": WorkflowResource.apiVersion(),
		"kind":       WorkflowResource.Kind,
		"metadata":   meta,
		"spec":       spec,
	}, nil
}

func NextStatus(action, current string) string {
	next := Actions[action].Status
	if next == "" || next == current {
		return ""
	}
	switch current {
	case "active", "failed":
		return next
	}
	return ""
}

func Finished(state string) bool {
	switch strings.TrimPrefix(state, "STATE_") {
	case "SUCCESS", "FAILED", "TIMEOUT":
		return true
	}
	return false
}

func Unfinished(workflows []Object) bool {
	for _, wf := range workflows {
		if !Finished(wf.State()) {
			return true
		}
	}
	return false
}

func Succeeded(state string) bool { return strings.TrimPrefix(state, "STATE_") == "SUCCESS" }

func sortByCreatedDesc(objs []Object) {
	sort.SliceStable(objs, func(a, b int) bool { return objs[a].Created().After(objs[b].Created()) })
}
