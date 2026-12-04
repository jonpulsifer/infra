package attest

import (
	"context"
	"fmt"
	"os"
	"strings"

	"gopkg.in/yaml.v3"
)

type InventoryMachine struct {
	Name       string `yaml:"-"`
	Serial     string `yaml:"serial"`
	MAC        string `yaml:"mac"`
	TPM        string `yaml:"tpm"`
	SecureBoot bool   `yaml:"secure_boot"`
	EKHash     string `yaml:"ek_hash"`
	EKHashECC  string `yaml:"ek_hash_ecc"`
	Class      string `yaml:"class"`
	Status     string `yaml:"status"`
}

func (m InventoryMachine) Pinned() map[string]string {
	p := map[string]string{}
	if m.EKHash != "" {
		p["rsa"] = strings.ToLower(m.EKHash)
	}
	if m.EKHashECC != "" {
		p["ecc"] = strings.ToLower(m.EKHashECC)
	}
	return p
}

type Inventory struct {
	bySerial map[string]InventoryMachine
}

func LoadInventory(path string) (*Inventory, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var doc struct {
		Machines map[string]InventoryMachine `yaml:"machines"`
	}
	if err := yaml.Unmarshal(b, &doc); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	inv := &Inventory{bySerial: map[string]InventoryMachine{}}
	for name, m := range doc.Machines {
		m.Name = name
		if m.Serial == "" {
			continue
		}
		key := serialKey(m.Serial)
		if other, dup := inv.bySerial[key]; dup {
			return nil, fmt.Errorf("%s: %s and %s share serial %s", path, other.Name, name, m.Serial)
		}
		inv.bySerial[key] = m
	}
	return inv, nil
}

func (inv *Inventory) BySerial(serial string) (InventoryMachine, bool) {
	m, ok := inv.bySerial[serialKey(serial)]
	return m, ok
}

func (inv *Inventory) Lookup(_ context.Context, serial string) (Machine, bool, error) {
	m, ok := inv.BySerial(serial)
	if !ok {
		return Machine{}, false, nil
	}
	return Machine{Name: m.Name, Serial: m.Serial, MAC: m.MAC, Class: m.Class, Status: m.Status, Pins: m.Pinned()}, true, nil
}

func (inv *Inventory) seed(f *fakeNetBox) {
	for _, m := range inv.bySerial {
		status := m.Status
		if status == "" {
			status = "active"
		}
		fields := map[string]any{"class": m.Class}
		if m.EKHash != "" {
			fields["ek_hash"], fields["approved_ek_hash"] = m.EKHash, m.EKHash
		}
		if m.EKHashECC != "" {
			fields["ek_hash_ecc"], fields["approved_ek_hash_ecc"] = m.EKHashECC, m.EKHashECC
		}
		f.add(m.Name, m.Serial, status, m.MAC, fields)
	}
}
