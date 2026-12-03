package attest

import (
	"context"
	"strings"
)

type Machine struct {
	Name        string
	Serial      string
	MAC         string
	Class       string
	Status      string
	Pins        map[string]string
	Approved    map[string]string
	NetBoxID    int
	FromNetBox  bool
	Quarantined bool
}

const (
	statusPlanned         = "planned"
	statusFailed          = "failed"
	statusDecommissioning = "decommissioning"
	statusOffline         = "offline"
)

type MachineSource interface {
	Lookup(ctx context.Context, serial string) (Machine, bool, error)
}

func (v *Verifier) lookupMachine(ctx context.Context, serial string) (Machine, bool, error) {
	nb, ok, err := v.NetBox.Lookup(ctx, serial)
	if err != nil {
		v.Log.Warn("NetBox lookup", "serial", serial, "err", err)
		return Machine{}, false, fail(reasonNetBox, "NetBox did not answer for serial %q: %v", serial, err)
	}
	return nb, ok, nil
}

const classControlPlane = "controlplane"

func (m Machine) controlPlane() bool {
	return strings.EqualFold(strings.TrimSpace(m.Class), classControlPlane)
}

func (m Machine) blocked() bool {
	if m.Quarantined {
		return true
	}
	switch strings.ToLower(m.Status) {
	case statusDecommissioning, statusOffline, statusFailed:
		return true
	}
	return false
}

func (m Machine) lifecycle() string {
	if m.Quarantined {
		return StatusQuarantined
	}
	return m.Status
}

func serialKey(s string) string {
	b := []byte(strings.TrimSpace(s))
	for i, c := range b {
		if c >= 'a' && c <= 'z' {
			b[i] = c - 'a' + 'A'
		}
	}
	return string(b)
}

func validSerial(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < 0x21 || s[i] > 0x7e {
			return false
		}
	}
	return true
}
