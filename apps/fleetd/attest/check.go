package attest

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"maps"
	"strings"
	"time"

	"github.com/google/go-attestation/attest"

	"github.com/jonpulsifer/infra/apps/fleetd/protocol"
)

type pcr0Seen struct {
	BIOS    string
	PCR0    string
	OnFile  string
	Changed bool
}

func validBIOS(s string) bool {
	if s == "" || len(s) > 64 || strings.TrimSpace(s) != s {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] > 0x7e {
			return false
		}
	}
	return true
}

func (v *Verifier) seePCR0(ctx context.Context, serial string, pcrs []attest.PCR, bios string) (seen *pcr0Seen, known bool) {
	if v.NetBox == nil || !validBIOS(bios) {
		return nil, false
	}
	var pcr0 string
	for _, p := range pcrs {
		if p.Index == 0 && p.QuoteVerified() {
			pcr0 = hex.EncodeToString(p.Digest)
		}
	}
	if pcr0 == "" {
		return nil, false
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	onFile, defined, err := v.NetBox.PCR0ByBIOS(ctx, serial)
	if err != nil {
		v.Log.Warn("NetBox PCR 0 lookup", "serial", serial, "err", err)
		return nil, false
	}
	if !defined {
		return nil, false
	}
	seen = &pcr0Seen{BIOS: bios, PCR0: pcr0, OnFile: onFile[bios]}
	seen.Changed = seen.OnFile != "" && !strings.EqualFold(seen.OnFile, pcr0)
	return seen, true
}

func (v *Verifier) notePCR0(rec *Record, seen *pcr0Seen, known bool) {
	if !known {
		return
	}
	rec.pcr0 = seen
	rec.PCR0Changed = seen != nil && seen.Changed
	if seen != nil {
		rec.BIOS = seen.BIOS
	}
	if rec.PCR0Changed {
		v.Log.Warn("PCR 0 changed at the same BIOS version", "machine", rec.Machine, "bios", seen.BIOS, "pcr0", seen.PCR0, "on_file", seen.OnFile)
		v.Audit.Emit(AuditEntry{Event: auditPCR0, Node: rec.Machine, Serial: rec.Serial, Class: rec.Class, Status: "changed", Reason: "bios " + seen.BIOS + " pcr0 " + seen.PCR0 + " on file " + seen.OnFile})
	}
}

func (v *Verifier) check(ctx context.Context, s *session, req protocol.RenewEvidence) (protocol.Renewed, error) {
	unproven := func(err error) (protocol.Renewed, error) {
		v.countCheck(s.machine.Name, protocol.VerdictRefused)
		return protocol.Renewed{}, v.reject(&s.machine, s.claim, err)
	}
	pcrs, err := v.quotedPCRs(s, req.Quote, req.PCRs)
	if err != nil {
		return unproven(err)
	}
	if !bytes.Equal(req.LDevID.Public, s.ldBlobs.Public) {
		return unproven(fail(reasonLDevID, "the check certifies a key that is not the LDevID on file"))
	}
	if _, err := v.checkLDevID(s, req.LDevID, s.ldBlobs); err != nil {
		return unproven(err)
	}
	policy, err := v.policyFor(s.machine.Class, true)
	if err != nil {
		return protocol.Renewed{}, err
	}
	events, err := v.replayBoot(pcrs, req.EventLog, policy, policy.EvaluateRenewal)
	if err != nil {
		if s.machine.controlPlane() {
			return protocol.Renewed{}, v.failInPlace(ctx, s, err, true)
		}
		if r := reasonOf(err); r != reasonInternal && r != reasonSession {
			v.countCheck(s.machine.Name, protocol.VerdictQuarantine)
		}
		return protocol.Renewed{}, v.quarantine(ctx, &s.machine, s.claim, nil, err, true)
	}
	if cur, ok, err := v.Store.Record(s.machine.Name); err != nil {
		return protocol.Renewed{}, err
	} else if ok {
		same := cur.Status == StatusAttested && strings.EqualFold(cur.LDevIDSerial, s.renew.LDevIDSerial)
		lifted := !s.lifted.IsZero() && cur.Status == StatusQuarantined && cur.UpdatedAt.Equal(s.lifted)
		if !same && !lifted {
			return unproven(fail(reasonStatus, "%s's record changed during the check; the newer record stands", s.machine.Name))
		}
	}
	now := v.Now()
	rec := *s.renew
	rec.Status = StatusAttested
	rec.Reason, rec.Detail, rec.CheckFailed = "", nil, ""
	rec.BootApplications = bootApplications(events)
	rec.noteBoot(events)
	rec.AttestedAt, rec.CheckedAt, rec.UpdatedAt = now, now, now
	if rec.LDevIDNotBefore.IsZero() {
		rec.LDevIDNotBefore = s.ldevidIssued
	}
	rec.check = true
	seen, known := v.seePCR0(ctx, s.machine.Serial, pcrs, req.BIOS)
	v.notePCR0(&rec, seen, known)
	if err := v.Store.Save(rec, s.devidFiles); err != nil {
		return protocol.Renewed{}, err
	}
	if s.devidFiles != nil {
		if err := v.Store.RetireOthers(rec.Serial, rec.Machine); err != nil {
			v.Log.Warn("retire old records", "machine", rec.Machine, "err", err)
		}
	}
	v.countCheck(s.machine.Name, protocol.VerdictPass)
	v.finish(ctx, rec, protocol.VerdictPass, "", nil)
	return protocol.Renewed{Checked: true, AttestedAt: now}, nil
}

type checkCount struct {
	N    uint64
	Last time.Time
}

func (v *Verifier) failInPlace(ctx context.Context, s *session, err error, check bool) error {
	var f *Failure
	if !errors.As(err, &f) || f.Reason == reasonInternal || f.Reason == reasonSession {
		return err
	}
	f.Unquarantined = true
	if check {
		v.countCheck(s.machine.Name, protocol.VerdictFailedNoQuarantine)
	}
	rec, ok, rerr := v.Store.Record(s.machine.Name)
	if rerr != nil {
		return rerr
	}
	if !ok {
		rec = *s.renew
	}
	if rec.Status != StatusAttested {
		v.Log.Warn("control-plane node failed attestation; its record is no longer a pass and stays", "machine", rec.Machine, "status", rec.Status, "reason", f.Reason)
		return err
	}
	rec.CheckFailed = f.Reason
	rec.Detail = []string{err.Error()}
	rec.UpdatedAt = v.Now()
	rec.check, rec.unquarantined = check, true
	if serr := v.Store.Save(rec, nil); serr != nil {
		v.Log.Error("record failed check", "machine", rec.Machine, "err", serr)
	}
	v.Log.Error("control-plane node failed attestation; not quarantined", "machine", rec.Machine, "reason", f.Reason, "err", f.Detail)
	v.finish(ctx, rec, protocol.VerdictFailedNoQuarantine, f.Reason, err)
	return err
}

func (v *Verifier) countCheck(machine, verdict string) {
	now := v.Now()
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.checks == nil {
		v.checks = map[[2]string]checkCount{}
	}
	c := v.checks[[2]string{machine, verdict}]
	c.N++
	c.Last = now
	v.checks[[2]string{machine, verdict}] = c
}

func (v *Verifier) Checks() map[[2]string]checkCount {
	v.mu.Lock()
	defer v.mu.Unlock()
	return maps.Clone(v.checks)
}
