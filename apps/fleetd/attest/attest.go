package attest

import (
	"bytes"
	"cmp"
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/subtle"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/go-attestation/attest"
	"github.com/google/go-tpm/legacy/tpm2"

	"github.com/jonpulsifer/infra/apps/fleetd/classes"
	"github.com/jonpulsifer/infra/apps/fleetd/netbox"
	"github.com/jonpulsifer/infra/apps/fleetd/protocol"
)

type Recorder interface {
	Record(ctx context.Context, r Record) error
}

type Verifier struct {
	NetBox        *NetBox
	Roots         *EKRoots
	Policies      map[string]*Policy
	Classes       classes.Table
	CA            *CA
	Store         *Store
	Recorders     []Recorder
	Audit         *Audit
	Log           *slog.Logger
	Now           func() time.Time
	SessionTTL    time.Duration
	BindingAuthor string
	OnChange      func()
	ChangeEvery   time.Duration
	AfterFunc     func(d time.Duration, f func())
	Installer     Installer
	Expected      func(ctx context.Context, serial string) (bool, error)
	Booted        func(ctx context.Context, s BootSession)

	mu        sync.Mutex
	sessions  map[string]*session
	verdicts  map[[2]string]uint64
	checks    map[[2]string]checkCount
	claims    map[int]time.Time
	pendNotes map[string]time.Time

	changeMu      sync.Mutex
	changePending bool
}

type session struct {
	machine      Machine
	claim        protocol.Machine
	eks          []VerifiedEK
	akPublic     []byte
	ak           *attest.AKPublic
	nonce        []byte
	secrets      map[string][]byte
	expires      time.Time
	passed       bool
	passedAt     time.Time
	renew        *Record
	akBlobs      protocol.Blobs
	ldBlobs      protocol.Blobs
	check        bool
	ldevidIssued time.Time
	devidFiles   map[string][]byte
	lifted       time.Time
	bind         bool
	macWritten   bool
	remote       string
	opened       time.Time
}

func (v *Verifier) random(n int) []byte {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return b
}

var claimLimits = []struct {
	name string
	max  int
	of   func(protocol.Machine) string
}{
	{"MAC", 17, func(m protocol.Machine) string { return m.MAC }},
	{"UUID", 36, func(m protocol.Machine) string { return m.UUID }},
	{"hostname", 253, func(m protocol.Machine) string { return m.Hostname }},
	{"manufacturer", 128, func(m protocol.Machine) string { return m.Manufacturer }},
	{"model", 128, func(m protocol.Machine) string { return m.Model }},
	{"SKU", 128, func(m protocol.Machine) string { return m.SKU }},
	{"BIOS version", 128, func(m protocol.Machine) string { return m.BIOS }},
}

func checkClaim(c protocol.Machine) error {
	if !validSerial(c.Serial) {
		return fail(reasonSerial, "the serial must be 1 to 64 printable ASCII characters")
	}
	for _, l := range claimLimits {
		if len(l.of(c)) > l.max {
			return fail(reasonField, "the %s is longer than %d bytes", l.name, l.max)
		}
	}
	if !netbox.ValidMAC(c.MAC) {
		return fail(reasonMACInvalid, "the MAC does not read as six colon-separated hex bytes")
	}
	return nil
}

func (v *Verifier) Start(ctx context.Context, req protocol.StartRequest, remote string) (protocol.StartResponse, error) {
	now := v.Now()
	if err := checkClaim(req.Machine); err != nil {
		return protocol.StartResponse{}, v.reject(nil, protocol.Machine{}, err)
	}
	req.Machine.Serial = serialKey(req.Machine.Serial)
	m, ok, err := v.lookupMachine(ctx, req.Machine.Serial)
	if err != nil {
		return protocol.StartResponse{}, v.reject(nil, req.Machine, err)
	}
	bind := ok && m.FromNetBox && m.NetBoxID != 0 && strings.EqualFold(m.Status, statusPlanned)
	if !ok {
		m = Machine{Name: intakeName(req.Machine), Serial: req.Machine.Serial, FromNetBox: true}
	}
	if m.blocked() {
		return protocol.StartResponse{}, v.reject(&m, req.Machine, fail(reasonStatus, "%s is %s and gets no identity; the owner changes that in NetBox", m.Name, m.lifecycle()))
	}
	if m.MAC != "" && normalMAC(req.Machine.MAC) != normalMAC(m.MAC) {
		return protocol.StartResponse{}, v.reject(&m, req.Machine, fail(reasonMACMismatch, "MAC %q is not %s's", req.Machine.MAC, m.Name))
	}
	if len(req.EKs) == 0 || len(req.EKs) > 2 {
		return protocol.StartResponse{}, v.reject(&m, req.Machine, fail(reasonEKMissing, "%d EKs; send the RSA EK, the ECC EK or both", len(req.EKs)))
	}
	var eks []VerifiedEK
	for _, e := range req.EKs {
		ek, err := v.Roots.Verify(e, now)
		if err != nil {
			return protocol.StartResponse{}, v.reject(&m, req.Machine, err)
		}
		if slices.ContainsFunc(eks, func(o VerifiedEK) bool { return o.Alg == ek.Alg }) {
			return protocol.StartResponse{}, v.reject(&m, req.Machine, fail(reasonEKMissing, "two %s EKs", ek.Alg))
		}
		eks = append(eks, ek)
	}
	if err := v.bindingAuthored(ctx, m); err != nil {
		return protocol.StartResponse{}, v.reject(&m, req.Machine, err)
	}
	if err := v.admitPins(ctx, m, req.Machine, eks); err != nil {
		return protocol.StartResponse{}, err
	}

	akPub, err := attest.ParseAKPublic(req.AK.Public)
	if err != nil {
		return protocol.StartResponse{}, v.reject(&m, req.Machine, fail(reasonAK, "AK public: %v", err))
	}
	s := &session{
		machine:  m,
		claim:    req.Machine,
		eks:      eks,
		akPublic: req.AK.Public,
		ak:       akPub,
		nonce:    v.random(32),
		secrets:  map[string][]byte{},
		expires:  now.Add(v.SessionTTL),
		remote:   remote,

		bind: bind,
	}
	resp := protocol.StartResponse{Nonce: s.nonce, Expires: s.expires}
	for _, ek := range eks {
		ap := attest.ActivationParameters{
			EK: ek.Public,
			AK: attest.AttestationParameters{
				Public:            req.AK.Public,
				CreateData:        req.AK.CreateData,
				CreateAttestation: req.AK.CreateAttestation,
				CreateSignature:   req.AK.CreateSignature,
			},
		}
		secret, ec, err := ap.Generate()
		if err != nil {
			return protocol.StartResponse{}, v.reject(&m, req.Machine, fail(reasonAK, "%v", err))
		}
		s.secrets[ek.Hash] = secret
		resp.Challenges = append(resp.Challenges, protocol.Challenge{EKHash: ek.Hash, Credential: ec.Credential, Secret: ec.Secret})
	}
	resp.Session = v.open(s)
	v.Log.Info("attestation started", "machine", m.Name, "class", m.Class, "status", m.Status, "eks", ekSummary(eks), "uuid", req.Machine.UUID)
	return resp, nil
}

func (v *Verifier) pend(ctx context.Context, m Machine, claim protocol.Machine, eks []VerifiedEK, err error) error {
	var f *Failure
	if !errors.As(err, &f) {
		return err
	}
	p := Pending{Serial: m.Serial, Machine: m.Name, MAC: normalMAC(claim.MAC), UUID: claim.UUID, EKHashes: map[string]string{}, Detail: f.Detail, Unknown: m.NetBoxID == 0, UpdatedAt: v.Now()}
	for _, e := range eks {
		p.EKHashes[e.Alg] = e.Hash
		if e.Issuer != "" && !slices.Contains(p.EKIssuers, e.Issuer) {
			p.EKIssuers = append(p.EKIssuers, e.Issuer)
		}
	}
	if old, found, _ := v.Store.Pending(m.Serial); !found || !old.sameClaim(p) {
		if serr := v.Store.SavePending(p); serr != nil {
			v.Log.Error("record pending claim", "serial", m.Serial, "err", serr)
		}
	}
	v.Log.Warn("intake waits for approval", "machine", m.Name, "serial", m.Serial, "eks", ekSummary(eks))
	v.count(protocol.VerdictPending, f.Reason)
	v.Audit.Emit(AuditEntry{Event: auditVerdict, Node: m.Name, Serial: m.Serial, Class: m.Class, Status: protocol.VerdictPending, Reason: f.Error()})
	if v.notePending(m.Serial) {
		if jerr := v.Store.Journal(map[string]any{"time": v.Now(), "machine": m.Name, "serial": m.Serial, "mac": claim.MAC, "verdict": protocol.VerdictPending, "reason": f.Reason, "detail": f.Detail, "ek_hashes": p.EKHashes}); jerr != nil {
			v.Log.Error("journal", "err", jerr)
		}
		if v.NetBox != nil && m.NetBoxID != 0 {
			ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
			if nerr := v.NetBox.MarkPending(ctx, m.Serial, f.Detail); nerr != nil {
				v.Log.Warn("NetBox pending note", "serial", m.Serial, "err", nerr)
			}
			cancel()
		}
	}
	v.changed()
	return f
}

const maxPendNotes = 1024

func (v *Verifier) notePending(serial string) bool {
	now := v.Now()
	key := serialKey(serial)
	v.mu.Lock()
	defer v.mu.Unlock()
	if last, seen := v.pendNotes[key]; seen && now.Sub(last) < claimEvery {
		return false
	}
	if v.pendNotes == nil {
		v.pendNotes = map[string]time.Time{}
	}
	if len(v.pendNotes) >= maxPendNotes {
		for k, t := range v.pendNotes {
			if now.Sub(t) >= claimEvery {
				delete(v.pendNotes, k)
			}
		}
		if len(v.pendNotes) >= maxPendNotes {
			return false
		}
	}
	v.pendNotes[key] = now
	return true
}

const confirmWindow = 5 * time.Minute

const sessionsPerMachine = 4

func (v *Verifier) open(s *session) string {
	id := hex.EncodeToString(v.random(16))
	now := v.Now()
	s.opened = now
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.sessions == nil {
		v.sessions = map[string]*session{}
	}
	var same []string
	for old, o := range v.sessions {
		waiting := o.passed && now.Sub(o.passedAt) < confirmWindow
		switch {
		case now.After(o.expires):
			delete(v.sessions, old)
		case o.machine.Name != s.machine.Name || waiting:
		case o.remote == s.remote:
			delete(v.sessions, old)
		default:
			same = append(same, old)
		}
	}
	slices.SortFunc(same, func(a, b string) int { return v.sessions[a].opened.Compare(v.sessions[b].opened) })
	for len(same) >= sessionsPerMachine {
		delete(v.sessions, same[0])
		same = same[1:]
	}
	v.sessions[id] = s
	return id
}

func checkPinned(m Machine, proven map[string]string, eks []VerifiedEK) error {
	planned := m.NetBoxID != 0 && strings.EqualFold(m.Status, statusPlanned)
	switch {
	case len(m.Approved) > 0:
		return matchPins(m, m.Approved, "approved", eks)
	case planned && len(proven) == 0 && len(m.Pins) > 0:
		return matchPins(m, m.Pins, "pinned", eks)
	case planned && len(proven) == 0:
		if i := slices.IndexFunc(eks, func(e VerifiedEK) bool { return e.Issuer == "" }); i >= 0 {
			return fail(reasonEKPending, "%s is planned, but its %s EK has no manufacturer certificate; its entry in the nodes file names its EKs to admit %s", m.Name, eks[i].Alg, ekSummary(eks))
		}
		return nil
	case m.NetBoxID == 0 || (len(proven) == 0 && len(m.Pins) == 0):
		return fail(reasonEKPending, "%s has no approved EK binding; its entry in the nodes file names its EKs once the owner checks %s against independent evidence", m.Name, ekSummary(eks))
	case len(proven) == 0:
		return fail(reasonBindingRemoved, "%s has no approved EK binding and no earlier pass of fleetd proved an EK for it; NetBox's ek_hash pins authorize nothing", m.Name)
	}
	if err := matchPins(m, proven, "proven", eks); err != nil {
		return fail(reasonBindingRemoved, "%s has no approved EK binding, and these EKs are not the ones fleetd proved for it: %s", m.Name, err.(*Failure).Detail)
	}
	return nil
}

func (v *Verifier) pinned(m Machine, eks []VerifiedEK) error {
	var proven map[string]string
	if len(m.Approved) == 0 {
		rec, found, err := v.Store.RecordBySerial(m.Serial)
		if err != nil {
			return err
		}
		if found {
			proven = rec.provenHashes()
		}
	}
	return checkPinned(m, proven, eks)
}

func (v *Verifier) admitPins(ctx context.Context, m Machine, claim protocol.Machine, eks []VerifiedEK) error {
	err := v.pinned(m, eks)
	if err == nil {
		return nil
	}
	if reasonOf(err) == reasonEKPending {
		return v.pend(ctx, m, claim, eks, err)
	}
	if len(m.Approved) > 0 {
		v.journalClaim(ctx, m, fmt.Sprintf("fleetd: refused a claim of this serial by EKs that are not its approved binding; nothing was recorded, and the binding stands (MAC %s, %s): %s", claim.MAC, ekSummary(eks), err))
	} else if reasonOf(err) == reasonBindingRemoved {
		v.journalClaim(ctx, m, fmt.Sprintf("fleetd: refused a claim of this serial: the device has no approved binding, and these EKs are not the ones an earlier pass proved; nothing was recorded (MAC %s, %s): %s", claim.MAC, ekSummary(eks), err))
	}
	return v.reject(&m, claim, err)
}

const claimEvery = 10 * time.Minute

func (v *Verifier) journalClaim(ctx context.Context, m Machine, comment string) {
	if v.NetBox == nil || m.NetBoxID == 0 {
		return
	}
	now := v.Now()
	v.mu.Lock()
	if v.claims == nil {
		v.claims = map[int]time.Time{}
	}
	if last, seen := v.claims[m.NetBoxID]; seen && now.Sub(last) < claimEvery {
		v.mu.Unlock()
		return
	}
	v.claims[m.NetBoxID] = now
	v.mu.Unlock()
	v.NetBox.journalLater(ctx, m.NetBoxID, "warning", netbox.Plain(comment), m.Serial)
}

func (v *Verifier) bindingAuthored(ctx context.Context, m Machine) error {
	if len(m.Approved) == 0 {
		return nil
	}
	err := v.checkAuthor(ctx, m)
	if err != nil {
		v.journalClaim(ctx, m, "fleetd: refused an attestation: "+err.Error())
	}
	return err
}

func (v *Verifier) checkAuthor(ctx context.Context, m Machine) error {
	if v.BindingAuthor == "" {
		return fail(reasonBindingAuthor, "%s's approved EK binding counts for nothing: no binding author is set", m.Name)
	}
	user, err := v.NetBox.bindingAuthor(ctx, m.NetBoxID, m.Approved)
	if err != nil {
		return fail(reasonBindingAuthor, "%s's approved EK binding counts for nothing: %v", m.Name, err)
	}
	if user != v.BindingAuthor {
		return fail(reasonBindingAuthor, "%s's binding last changed by %s, not Terraform", m.Name, user)
	}
	return nil
}

func matchPins(m Machine, pinned map[string]string, what string, eks []VerifiedEK) error {
	for _, alg := range slices.Sorted(maps.Keys(pinned)) {
		want := pinned[alg]
		i := slices.IndexFunc(eks, func(e VerifiedEK) bool { return e.Alg == alg })
		if i < 0 {
			return fail(reasonEKMissing, "%s's %s %s EK was not sent", m.Name, what, alg)
		}
		if eks[i].Hash != want {
			return fail(reasonEKHash, "%s EK %s is not %s's %s %s", alg, eks[i].Hash, m.Name, what, want)
		}
	}
	for _, ek := range eks {
		if ek.Issuer == "" && pinned[ek.Alg] != ek.Hash {
			return fail(reasonEKUnpinned, "the %s EK has no certificate and no %s hash", ek.Alg, what)
		}
	}
	return nil
}

func ekSummary(eks []VerifiedEK) string {
	parts := make([]string, 0, len(eks))
	for _, e := range eks {
		parts = append(parts, e.Alg+":"+e.Hash)
	}
	return strings.Join(parts, " ")
}

func (v *Verifier) peekSession(id string, passed bool) (*session, bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	s, ok := v.sessions[id]
	if !ok || v.Now().After(s.expires) || s.passed != passed {
		return nil, false
	}
	return s, true
}

func (v *Verifier) takeSession(id string, passed bool) (*session, bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	s, ok := v.sessions[id]
	if !ok {
		return nil, false
	}
	if v.Now().After(s.expires) {
		delete(v.sessions, id)
		return nil, false
	}
	if s.passed != passed {
		return nil, false
	}
	delete(v.sessions, id)
	return s, true
}

func (v *Verifier) Evidence(ctx context.Context, id string, req protocol.EvidenceRequest) (protocol.Verdict, error) {
	s, ok := v.takeSession(id, false)
	if !ok || s.renew != nil {
		return protocol.Verdict{}, fail(reasonSession, "no open session %q", id)
	}
	refuse := func(err error) (protocol.Verdict, error) {
		if v.unattended(ctx, s) {
			return protocol.Verdict{}, v.unattendedBoot(ctx, s, err)
		}
		return protocol.Verdict{}, v.refuse(ctx, &s.machine, s.claim, s.eks, err)
	}

	for hash, want := range s.secrets {
		i := slices.IndexFunc(req.Activated, func(a protocol.Activated) bool { return a.EKHash == hash })
		if i < 0 || subtle.ConstantTimeCompare(req.Activated[i].Secret, want) != 1 {
			return protocol.Verdict{}, v.reject(&s.machine, s.claim, fail(reasonActivation, "the credential for EK %s was not activated", hash))
		}
	}

	pcrs, err := v.quotedPCRs(s, req.Quote, req.PCRs)
	if err != nil {
		return refuse(err)
	}
	policy, err := v.policyFor(s.machine.Class, false)
	if err != nil {
		return refuse(err)
	}
	events, err := v.replayBoot(pcrs, req.EventLog, policy, policy.Evaluate)
	if err != nil {
		return refuse(err)
	}
	ldevid, err := v.checkLDevID(s, req.LDevID, req.LDevIDBlobs)
	if err != nil {
		return refuse(err)
	}
	if !bytes.Equal(req.AKBlobs.Public, s.akPublic) || len(req.AKBlobs.Private) == 0 {
		return refuse(fail(reasonLDevID, "the AK blobs are not the activated AK"))
	}
	m, err := v.confirmPlanned(ctx, s)
	if err != nil {
		return protocol.Verdict{}, v.reject(&s.machine, s.claim, err)
	}
	s.machine = m

	now := v.Now()
	ldevidCert, lakCert, err := v.issue(ldevid, s.ak.Public, s.machine, now)
	if err != nil {
		return protocol.Verdict{}, err
	}
	rec := v.baseRecord(s.machine, s.claim, s.eks)
	rec.Status = StatusAttested
	rec.EKProven = true
	rec.ProvenEKs = maps.Clone(rec.EKHashes)
	rec.LDevIDSerial = serialHex(ldevidCert)
	rec.LDevIDNotAfter = ldevidCert.NotAfter
	rec.LDevIDNotBefore = ldevidCert.NotBefore
	rec.LAKSerial = serialHex(lakCert)
	rec.AttestedAt = now
	rec.BootApplications = bootApplications(events)
	rec.noteBoot(events)
	rec.Network = v.attestedNetwork(ctx, s, req)
	rec.approved = s.machine.Approved
	files := map[string][]byte{
		fileLDevIDCert: v.CA.LeafPEM(ldevidCert),
		fileLAKCert:    v.CA.LeafPEM(lakCert),
		fileChain:      v.CA.ChainPEM(),
		fileLDevIDPub:  req.LDevIDBlobs.Public,
		fileLDevIDPriv: req.LDevIDBlobs.Private,
		fileAKPub:      req.AKBlobs.Public,
		fileAKPriv:     req.AKBlobs.Private,
	}
	if err := v.Store.Save(rec, files); err != nil {
		return protocol.Verdict{}, fmt.Errorf("save %s: %w", s.machine.Name, err)
	}
	if err := v.Store.RetireOthers(s.machine.Serial, s.machine.Name); err != nil {
		v.Log.Warn("retire old records", "machine", s.machine.Name, "err", err)
	}
	if err := v.Store.ClearPending(s.machine.Serial); err != nil {
		v.Log.Warn("clear pending claim", "machine", s.machine.Name, "err", err)
	}
	if s.bind {
		v.intakePass(s)
	}
	v.mu.Lock()
	s.passed = true
	s.passedAt = v.Now()
	v.sessions[id] = s
	v.mu.Unlock()
	v.finish(ctx, rec, protocol.VerdictPass, "", nil)
	chain := make([][]byte, 0, len(v.CA.Chain))
	for _, c := range v.CA.Chain {
		chain = append(chain, c.Raw)
	}
	return protocol.Verdict{Verdict: protocol.VerdictPass, LDevIDCert: ldevidCert.Raw, LAKCert: lakCert.Raw, Chain: chain}, nil
}

func (v *Verifier) unattended(ctx context.Context, s *session) bool {
	if v.Expected == nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	ok, err := v.Expected(ctx, s.claim.Serial)
	if err != nil {
		v.Log.Warn("whether the machine is expected in HookOS", "serial", s.claim.Serial, "err", err)
		return true
	}
	return !ok
}

func (v *Verifier) unattendedBoot(ctx context.Context, s *session, cause error) error {
	detail := cause.Error()
	if v.NetBox != nil && s.machine.NetBoxID != 0 {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		comment := netbox.Plain("fleetd: an unexpected HookOS boot failed attestation and was refused; nothing was recorded, and the node keeps its identity: " + detail)
		if err := v.NetBox.Journal(ctx, s.machine.NetBoxID, "warning", comment); err != nil {
			v.Log.Warn("journal an unattended boot", "machine", s.machine.Name, "err", err)
		}
	}
	return v.reject(&s.machine, s.claim, fail(reasonUnattended, "%s booted HookOS while no run expected it, and its attestation failed: %s", s.machine.Name, detail))
}

func (v *Verifier) confirmPlanned(ctx context.Context, s *session) (Machine, error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	m, err := v.confirmBinding(ctx, s)
	if err != nil || !s.bind {
		return m, err
	}
	wrote, err := v.NetBox.Bind(ctx, m.NetBoxID, s.claim)
	if errors.Is(err, netbox.ErrMACTaken) {
		return Machine{}, fail(reasonMACMismatch, "%s: %v", m.Name, err)
	}
	if err != nil {
		return Machine{}, fail(reasonNetBox, "bind %s to MAC %s: %v", m.Name, normalMAC(s.claim.MAC), err)
	}
	s.macWritten = wrote
	return m, nil
}

func (v *Verifier) confirmBinding(ctx context.Context, s *session) (Machine, error) {
	m, ok, err := v.lookupMachine(ctx, s.claim.Serial)
	if err != nil {
		return Machine{}, err
	}
	if !ok || m.NetBoxID != s.machine.NetBoxID || m.blocked() || strings.EqualFold(m.Status, statusPlanned) != s.bind {
		return Machine{}, fail(reasonStatus, "%s is no longer the device this session started for; attest again", s.machine.Name)
	}
	if !maps.Equal(m.Approved, s.machine.Approved) {
		return Machine{}, fail(reasonBinding, "%s's approved EK binding changed during the session; attest again", m.Name)
	}
	if err := v.bindingAuthored(ctx, m); err != nil {
		return Machine{}, err
	}
	if err := v.pinned(m, s.eks); err != nil {
		return Machine{}, err
	}
	if m.MAC != "" && normalMAC(m.MAC) != normalMAC(s.claim.MAC) {
		return Machine{}, fail(reasonMACMismatch, "%s is bound to MAC %s, not %q", m.Name, m.MAC, s.claim.MAC)
	}
	return m, nil
}

func (v *Verifier) intakePass(s *session) {
	reason := "bound to the declared stub; MAC already on file"
	if s.macWritten {
		reason = "bound to the declared stub; MAC written"
	}
	v.Log.Info("intake pass", "machine", s.machine.Name, "serial", s.machine.Serial, "reason", reason)
	v.Audit.Emit(AuditEntry{Event: auditIntake, Node: s.machine.Name, Serial: s.machine.Serial, Class: s.machine.Class, Status: protocol.VerdictPass, Reason: reason})
}

func (v *Verifier) Retire(serial string) error {
	n, err := v.Store.Retire(serial, v.Now())
	if err != nil {
		return err
	}
	if n > 0 {
		v.Log.Info("record retired", "serial", serial, "records", n)
	}
	return nil
}

func (v *Verifier) BackfillNetBox(ctx context.Context) {
	if v.NetBox == nil {
		return
	}
	recs, err := v.Store.Records()
	if err != nil {
		v.Log.Warn("NetBox backfill", "err", err)
		return
	}
	for _, rec := range recs {
		if ctx.Err() != nil {
			return
		}
		if rec.Status != StatusAttested || !v.ownIntake(rec) {
			continue
		}
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		written, err := v.NetBox.Backfill(ctx, rec)
		cancel()
		if err != nil {
			v.Log.Warn("NetBox backfill", "machine", rec.Machine, "serial", rec.Serial, "err", err)
			continue
		}
		if written {
			v.Log.Info("NetBox verdict backfilled from fleetd's record", "machine", rec.Machine, "serial", rec.Serial, "ldevid_serial", rec.LDevIDSerial, "attested_at", rec.AttestedAt)
			v.Audit.Emit(AuditEntry{Event: auditVerdict, Node: rec.Machine, Serial: rec.Serial, Class: rec.Class, Status: "backfilled", Reason: "ldevid " + rec.LDevIDSerial})
		}
	}
}

func (v *Verifier) ownIntake(rec Record) bool {
	if rec.EKProven {
		return true
	}
	if !rec.LDevIDNotBefore.IsZero() || rec.Renewed {
		return false
	}
	return v.Store.HasFiles(rec.Machine)
}

func (v *Verifier) issue(ldevid, ak crypto.PublicKey, m Machine, now time.Time) (*x509.Certificate, *x509.Certificate, error) {
	subject := Subject{Machine: m.Name, Serial: m.Serial, Class: m.Class}
	ldevidCert, err := v.CA.Issue(ldevid, subject, "LDevID", now)
	if err != nil {
		return nil, nil, fmt.Errorf("issue LDevID: %w", err)
	}
	lakCert, err := v.CA.Issue(ak, subject, "LAK", now)
	if err != nil {
		return nil, nil, fmt.Errorf("issue LAK: %w", err)
	}
	v.Audit.Emit(AuditEntry{Event: auditIssue, Node: m.Name, Serial: m.Serial, Class: m.Class, Status: "issued", Reason: "ldevid " + serialHex(ldevidCert) + " lak " + serialHex(lakCert)})
	return ldevidCert, lakCert, nil
}

func (v *Verifier) replayBoot(pcrs []attest.PCR, eventLog []byte, policy *Policy, evaluate func([]attest.Event) []string) ([]attest.Event, error) {
	log, err := attest.ParseEventLog(eventLog)
	if err != nil {
		return nil, fail(reasonEventLog, "%v", err)
	}
	events, err := log.Verify(pcrs)
	if err != nil {
		return nil, fail(reasonEventLog, "the event log does not replay to the quoted PCRs: %v", err)
	}
	if err := policy.coverage(pcrs, events); err != nil {
		return nil, err
	}
	if violations := evaluate(events); len(violations) > 0 {
		return nil, &Failure{Reason: reasonPolicy, Detail: strings.Join(violations, "; ")}
	}
	return events, nil
}

func (v *Verifier) quotedPCRs(s *session, quote protocol.Quote, values []protocol.PCR) ([]attest.PCR, error) {
	var pcrs []attest.PCR
	seen := map[int]bool{}
	for _, p := range values {
		if seen[p.Index] || len(p.Digest) != crypto.SHA256.Size() {
			return nil, fail(reasonQuote, "PCR %d is repeated or not SHA-256", p.Index)
		}
		seen[p.Index] = true
		pcrs = append(pcrs, attest.PCR{Index: p.Index, Digest: p.Digest, DigestAlg: crypto.SHA256})
	}
	if err := s.ak.Verify(attest.Quote{Quote: quote.Quote, Signature: quote.Signature}, pcrs, s.nonce); err != nil {
		return nil, fail(reasonQuote, "%v", err)
	}
	policy, err := v.policyFor(s.machine.Class, false)
	if err != nil {
		return nil, err
	}
	for _, want := range policy.PCRs {
		i := slices.IndexFunc(pcrs, func(p attest.PCR) bool { return p.Index == want })
		if i < 0 || !pcrs[i].QuoteVerified() {
			return nil, fail(reasonQuote, "the quote does not cover PCR %d", want)
		}
	}
	return pcrs, nil
}

func (v *Verifier) checkLDevID(s *session, certified protocol.Certified, blobs protocol.Blobs) (crypto.PublicKey, error) {
	cp := attest.CertificationParameters{
		Public:            certified.Public,
		CreateAttestation: certified.Attestation,
		CreateSignature:   certified.Signature,
	}
	if err := cp.Verify(attest.VerifyOpts{Public: s.ak.Public, Hash: s.ak.Hash}); err != nil {
		return nil, fail(reasonLDevID, "%v", err)
	}
	att, err := tpm2.DecodeAttestationData(certified.Attestation)
	if err != nil {
		return nil, fail(reasonLDevID, "%v", err)
	}
	if !bytes.Equal(att.ExtraData, s.nonce) {
		return nil, fail(reasonLDevID, "the certification is not qualified by this session's nonce")
	}
	pub, err := tpm2.DecodePublic(certified.Public)
	if err != nil {
		return nil, fail(reasonLDevID, "%v", err)
	}
	if pub.Attributes&tpm2.FlagSign == 0 || pub.Attributes&tpm2.FlagDecrypt != 0 {
		return nil, fail(reasonLDevID, "the LDevID must be a signing key only")
	}
	if pub.Type != tpm2.AlgECC || pub.ECCParameters == nil || pub.ECCParameters.CurveID != tpm2.CurveNISTP256 {
		return nil, fail(reasonLDevID, "the LDevID must be ECC P-256")
	}
	key, err := pub.Key()
	if err != nil {
		return nil, fail(reasonLDevID, "%v", err)
	}
	if !bytes.Equal(blobs.Public, certified.Public) || len(blobs.Private) == 0 {
		return nil, fail(reasonLDevID, "the LDevID blobs are not the certified key")
	}
	return key, nil
}

func (v *Verifier) Confirm(ctx context.Context, id string, req protocol.ConfirmRequest) (protocol.ConfirmResponse, error) {
	s, ok := v.peekSession(id, true)
	if !ok {
		return protocol.ConfirmResponse{}, fail(reasonSession, "no passed session %q", id)
	}
	signed := len(req.Signature) > 0
	if signed {
		if err := confirmSigned(s, req.Signature); err != nil {
			return protocol.ConfirmResponse{}, v.reject(&s.machine, s.claim, err)
		}
	}
	if s, ok = v.takeSession(id, true); !ok {
		return protocol.ConfirmResponse{}, fail(reasonSession, "no passed session %q", id)
	}
	rec, found, err := v.Store.Record(s.machine.Name)
	if err != nil {
		return protocol.ConfirmResponse{}, err
	}
	if !found || !rec.Issued() {
		return protocol.ConfirmResponse{}, fail(reasonSession, "%s has no issued LDevID", s.machine.Name)
	}
	rec.Confirmed = true
	rec.NVIndexes = req.NVIndexes
	rec.UpdatedAt = v.Now()
	if err := v.Store.Save(rec, nil); err != nil {
		return protocol.ConfirmResponse{}, err
	}
	v.Log.Info("attestation confirmed", "machine", rec.Machine, "nv_indexes", req.NVIndexes)
	if s.renew == nil {
		rec.approved = s.machine.Approved
	}
	v.record(ctx, rec)
	v.changed()
	resp := protocol.ConfirmResponse{Status: "confirmed"}
	if v.Installer != nil && s.renew == nil && rec.EKProven {
		if !signed {
			v.withholdCode(rec, errors.New("unsigned-confirm"))
		} else if c, ok := v.installCode(ctx, rec, s); ok {
			resp.InstallCodeEKHash, resp.InstallCodeCredential, resp.InstallCodeSecret = c.EKHash, c.Credential, c.Secret
		}
	}
	if signed && s.renew == nil {
		v.handOver(ctx, id, s)
	}
	return resp, nil
}

func confirmSigned(s *session, raw []byte) error {
	sig, err := tpm2.DecodeSignature(bytes.NewBuffer(raw))
	if err != nil || sig.Alg != tpm2.AlgECDSA || sig.ECC == nil || sig.ECC.HashAlg != tpm2.AlgSHA256 {
		return fail(reasonConfirm, "the confirm's signature is not ECDSA over SHA-256")
	}
	pub, ok := s.ak.Public.(*ecdsa.PublicKey)
	if !ok || !ecdsa.Verify(pub, protocol.ConfirmDigest(s.nonce), sig.ECC.R, sig.ECC.S) {
		return fail(reasonConfirm, "the confirm is not signed by the session's AK")
	}
	return nil
}

func (v *Verifier) RenewStart(ctx context.Context, serial string, d protocol.DevID, check bool, remote string) (protocol.RenewStart, error) {
	m, ok, err := v.lookupMachine(ctx, serial)
	if err != nil {
		return protocol.RenewStart{}, v.reject(nil, protocol.Machine{Serial: serial}, err)
	}
	if !ok {
		return protocol.RenewStart{}, fail(reasonUnknownMachine, "no machine has serial %q", serial)
	}
	if m.blocked() {
		return protocol.RenewStart{}, v.reject(&m, protocol.Machine{Serial: m.Serial, MAC: m.MAC}, fail(reasonStatus, "%s is %s and gets no renewal; the owner changes that in NetBox", m.Name, m.lifecycle()))
	}
	if !check && strings.EqualFold(m.Status, statusPlanned) {
		if v.NetBox != nil && m.NetBoxID != 0 {
			v.NetBox.journalLater(ctx, m.NetBoxID, "warning", "fleetd: refused a renewal while the device is planned; it attests from HookOS against its approved EK binding", m.Serial)
		}
		return protocol.RenewStart{}, v.reject(&m, protocol.Machine{Serial: m.Serial, MAC: m.MAC}, fail(reasonStatus, "%s is planned and gets no renewal; it attests from HookOS", m.Name))
	}
	checked, err := v.VerifyDevID(d, m.Name, m.Serial)
	if err != nil {
		return protocol.RenewStart{}, v.reject(&m, protocol.Machine{Serial: m.Serial, MAC: m.MAC}, err)
	}
	rec, found, err := v.Store.Record(m.Name)
	if err != nil {
		return protocol.RenewStart{}, err
	}
	if found && rec.Status == StatusRetired {
		return protocol.RenewStart{}, v.reject(&m, protocol.Machine{Serial: m.Serial, MAC: m.MAC}, fail(reasonStatus, "%s is retired and gets no renewal; it attests from HookOS again once it is planned", m.Name))
	}
	var devidFiles map[string][]byte
	var lifted time.Time
	if found && rec.Status == StatusQuarantined {
		if v.NetBox == nil || !m.FromNetBox {
			return protocol.RenewStart{}, v.reject(&m, protocol.Machine{Serial: m.Serial, MAC: m.MAC}, fail(reasonStatus, "%s is quarantined, and only the owner lifts that in NetBox", m.Name))
		}
		lifted = rec.UpdatedAt
	}
	if !found || !lifted.IsZero() {
		uuid, proven := rec.UUID, rec.ProvenEKs
		rec = Record{
			UUID: uuid, ProvenEKs: proven,
			Machine: m.Name, Serial: m.Serial, RSAEKCert: d.RSAEKCert, Confirmed: d.Confirmed, EKHashes: hashesByAlg(d),
			Status: StatusAttested, Class: m.Class, AttestedAt: d.AttestedAt,
			LDevIDSerial: serialHex(checked.LDevID), LDevIDNotAfter: checked.LDevID.NotAfter, LDevIDNotBefore: checked.LDevID.NotBefore, LAKSerial: serialHex(checked.LAK),
		}
		devidFiles = map[string][]byte{
			fileLDevIDCert: []byte(d.LDevIDCert), fileLAKCert: []byte(d.LAKCert), fileChain: []byte(d.Chain),
			fileLDevIDPub: d.LDevIDPublic, fileLDevIDPriv: d.LDevIDPrivate, fileAKPub: d.AKPublic, fileAKPriv: d.AKPrivate,
		}
	}
	rec.EKProven = false
	now := v.Now()
	s := &session{
		machine:      m,
		claim:        protocol.Machine{Serial: m.Serial, MAC: m.MAC, UUID: rec.UUID},
		akPublic:     d.AKPublic,
		ak:           checked.AK,
		nonce:        v.random(32),
		expires:      now.Add(v.SessionTTL),
		renew:        &rec,
		akBlobs:      protocol.Blobs{Public: d.AKPublic, Private: d.AKPrivate},
		ldBlobs:      protocol.Blobs{Public: d.LDevIDPublic, Private: d.LDevIDPrivate},
		check:        check,
		ldevidIssued: checked.LDevID.NotBefore,
		devidFiles:   devidFiles,
		lifted:       lifted,
	}
	s.remote = remote
	id := v.open(s)
	v.Log.Info("renewal started", "machine", m.Name, "class", m.Class, "check", check)
	return protocol.RenewStart{Session: id, Nonce: s.nonce, Check: check}, nil
}

type CheckedDevID struct {
	LDevID *x509.Certificate
	LAK    *x509.Certificate
	AK     *attest.AKPublic
}

func (v *Verifier) VerifyDevID(d protocol.DevID, machine, serial string) (CheckedDevID, error) {
	if d.Machine != machine || serialKey(d.Serial) != serialKey(serial) {
		return CheckedDevID{}, fail(reasonDevID, "the DevID on file names %s %s, not %s %s", d.Machine, d.Serial, machine, serial)
	}
	now := v.Now()
	ldevid, err := v.CA.VerifyLeaf(d.LDevIDCert, machine, serial, now)
	if err != nil {
		return CheckedDevID{}, fail(reasonDevID, "LDevID on file: %v", err)
	}
	if !slices.Contains(ldevid.ExtKeyUsage, x509.ExtKeyUsageClientAuth) {
		return CheckedDevID{}, fail(reasonDevID, "the LDevID on file lacks the client-auth key usage; it is not an LDevID")
	}
	lak, err := v.CA.VerifyLeaf(d.LAKCert, machine, serial, now)
	if err != nil {
		return CheckedDevID{}, fail(reasonDevID, "LAK on file: %v", err)
	}
	if len(lak.ExtKeyUsage) != 0 || len(lak.UnknownExtKeyUsage) != 0 {
		return CheckedDevID{}, fail(reasonDevID, "the LAK on file carries an extended key usage; it is not a LAK")
	}
	akPub, err := tpm2.DecodePublic(d.AKPublic)
	if err != nil {
		return CheckedDevID{}, fail(reasonDevID, "AK blob on file: %v", err)
	}
	if akPub.Attributes&tpm2.FlagRestricted == 0 || akPub.Attributes&tpm2.FlagSign == 0 || akPub.Attributes&tpm2.FlagDecrypt != 0 {
		return CheckedDevID{}, fail(reasonDevID, "the AK blob on file is not a restricted signing key")
	}
	ak, err := attest.ParseAKPublic(d.AKPublic)
	if err != nil {
		return CheckedDevID{}, fail(reasonDevID, "AK blob on file: %v", err)
	}
	if !sameKey(ak.Public, lak.PublicKey) {
		return CheckedDevID{}, fail(reasonDevID, "the AK blob on file is not the key the LAK certifies")
	}
	ldPub, err := tpm2.DecodePublic(d.LDevIDPublic)
	if err != nil {
		return CheckedDevID{}, fail(reasonDevID, "LDevID blob on file: %v", err)
	}
	if ldPub.Attributes&tpm2.FlagSign == 0 || ldPub.Attributes&tpm2.FlagRestricted != 0 || ldPub.Attributes&tpm2.FlagDecrypt != 0 {
		return CheckedDevID{}, fail(reasonDevID, "the LDevID blob on file is not an unrestricted signing key")
	}
	ldKey, err := ldPub.Key()
	if err != nil || !sameKey(ldKey, ldevid.PublicKey) {
		return CheckedDevID{}, fail(reasonDevID, "the LDevID blob on file is not the key the LDevID certifies")
	}
	return CheckedDevID{LDevID: ldevid, LAK: lak, AK: ak}, nil
}

func (v *Verifier) RenewAllowed(ctx context.Context, serial string) error {
	if !validSerial(serial) {
		return v.reject(nil, protocol.Machine{}, fail(reasonSerial, "the serial must be 1 to 64 printable ASCII characters"))
	}
	m, ok, err := v.lookupMachine(ctx, serial)
	if err != nil {
		return v.reject(nil, protocol.Machine{Serial: serial}, err)
	}
	if ok && m.blocked() {
		return v.reject(&m, protocol.Machine{Serial: m.Serial, MAC: m.MAC}, fail(reasonStatus, "%s is %s and gets no renewal; the owner changes that in NetBox", m.Name, m.lifecycle()))
	}
	return nil
}

func sameKey(a, b crypto.PublicKey) bool {
	da, err := x509.MarshalPKIXPublicKey(a)
	if err != nil {
		return false
	}
	db, err := x509.MarshalPKIXPublicKey(b)
	if err != nil {
		return false
	}
	return bytes.Equal(da, db)
}

func hashesByAlg(d protocol.DevID) map[string]string {
	if len(d.EKHashesByAlg) > 0 {
		return maps.Clone(d.EKHashesByAlg)
	}
	if len(d.EKHashes) == 0 {
		return nil
	}
	out := map[string]string{}
	switch {
	case len(d.EKHashes) == 2:
		out["rsa"], out["ecc"] = d.EKHashes[0], d.EKHashes[1]
	case d.RSAEKCert:
		out["rsa"] = d.EKHashes[0]
	default:
		out["ecc"] = d.EKHashes[0]
	}
	return out
}

func (v *Verifier) RenewEvidence(ctx context.Context, id string, req protocol.RenewEvidence) (protocol.Renewed, error) {
	s, ok := v.takeSession(id, false)
	if !ok || s.renew == nil {
		return protocol.Renewed{}, fail(reasonSession, "no open renewal %q", id)
	}
	if s.check {
		return v.check(ctx, s, req)
	}
	refuse := func(err error) (protocol.Renewed, error) {
		if s.machine.controlPlane() {
			return protocol.Renewed{}, v.failInPlace(ctx, s, err, false)
		}
		return protocol.Renewed{}, v.refuse(ctx, &s.machine, s.claim, nil, err)
	}
	pcrs, err := v.quotedPCRs(s, req.Quote, req.PCRs)
	if err != nil {
		return protocol.Renewed{}, v.reject(&s.machine, s.claim, err)
	}
	policy, err := v.policyFor(s.machine.Class, true)
	if err != nil {
		return refuse(err)
	}
	events, err := v.replayBoot(pcrs, req.EventLog, policy, policy.EvaluateRenewal)
	if err != nil {
		return refuse(err)
	}
	if !bytes.Equal(req.LDevID.Public, s.ldBlobs.Public) {
		return refuse(fail(reasonLDevID, "a renewal certifies the LDevID key on file again, not another key; attest from HookOS for a new key"))
	}
	ldevid, err := v.checkLDevID(s, req.LDevID, s.ldBlobs)
	if err != nil {
		return refuse(err)
	}
	now := v.Now()
	ldevidCert, lakCert, err := v.issue(ldevid, s.ak.Public, s.machine, now)
	if err != nil {
		return protocol.Renewed{}, err
	}
	rec := *s.renew
	rec.Status = StatusAttested
	rec.Reason, rec.Detail, rec.CheckFailed = "", nil, ""
	rec.Class = s.machine.Class
	rec.LDevIDSerial = serialHex(ldevidCert)
	rec.LDevIDNotAfter = ldevidCert.NotAfter
	rec.LDevIDNotBefore = ldevidCert.NotBefore
	rec.LAKSerial = serialHex(lakCert)
	rec.AttestedAt = now
	rec.CheckedAt = now
	rec.UpdatedAt = now
	rec.Renewed = true
	rec.BootApplications = bootApplications(events)
	rec.noteBoot(events)
	seen, known := v.seePCR0(ctx, s.machine.Serial, pcrs, req.BIOS)
	v.notePCR0(&rec, seen, known)
	files := map[string][]byte{
		fileLDevIDCert: v.CA.LeafPEM(ldevidCert),
		fileLAKCert:    v.CA.LeafPEM(lakCert),
		fileChain:      v.CA.ChainPEM(),
		fileLDevIDPub:  s.ldBlobs.Public,
		fileLDevIDPriv: s.ldBlobs.Private,
		fileAKPub:      s.akBlobs.Public,
		fileAKPriv:     s.akBlobs.Private,
	}
	if err := v.Store.Save(rec, files); err != nil {
		return protocol.Renewed{}, fmt.Errorf("save %s: %w", s.machine.Name, err)
	}
	v.finish(ctx, rec, protocol.VerdictPass, "", nil)
	return protocol.Renewed{LDevIDCert: string(v.CA.LeafPEM(ldevidCert)), LAKCert: string(v.CA.LeafPEM(lakCert))}, nil
}

func (v *Verifier) baseRecord(m Machine, claim protocol.Machine, eks []VerifiedEK) Record {
	r := Record{Machine: m.Name, Serial: m.Serial, UUID: claim.UUID, MAC: normalMAC(claim.MAC), Class: m.Class, Model: claim.Model, SKU: claim.SKU, BIOS: claim.BIOS, UpdatedAt: v.Now()}
	if len(eks) > 0 {
		r.EKHashes = map[string]string{}
		for _, e := range eks {
			r.EKHashes[e.Alg] = e.Hash
			if e.Issuer != "" && !slices.Contains(r.EKIssuers, e.Issuer) {
				r.EKIssuers = append(r.EKIssuers, e.Issuer)
			}
			if e.Alg == "rsa" && e.Issuer != "" {
				r.RSAEKCert = true
			}
		}
	}
	return r
}

func (v *Verifier) reject(m *Machine, claim protocol.Machine, err error) error {
	var f *Failure
	if !errors.As(err, &f) {
		return err
	}
	f.Unauthenticated = true
	if f.Reason == reasonSerial || f.Reason == reasonField || f.Reason == reasonMACInvalid {
		v.count(protocol.VerdictRefused, f.Reason)
		v.changed()
		return f
	}
	serial, mac, detail := clip(claim.Serial), clip(claim.MAC), clip(f.Detail)
	entry := map[string]any{"time": v.Now(), "serial": serial, "mac": mac, "verdict": protocol.VerdictRefused, "reason": f.Reason, "detail": detail}
	audit := AuditEntry{Event: auditVerdict, Serial: serial, Status: protocol.VerdictRefused, Reason: clip(f.Reason + ": " + f.Detail)}
	if m != nil {
		entry["machine"] = m.Name
		audit.Node, audit.Class = m.Name, m.Class
	}
	v.Log.Warn("request refused", "machine", audit.Node, "serial", serial, "mac", mac, "reason", f.Reason, "err", detail)
	v.count(protocol.VerdictRefused, f.Reason)
	v.Audit.Emit(audit)
	if jerr := v.Store.Journal(entry); jerr != nil {
		v.Log.Error("journal", "err", jerr)
	}
	v.changed()
	return f
}

const maxEcho = 128

func clip(s string) string {
	if len(s) <= maxEcho {
		return s
	}
	return strings.ToValidUTF8(s[:maxEcho], "") + "..."
}

func (v *Verifier) refuse(ctx context.Context, m *Machine, claim protocol.Machine, eks []VerifiedEK, err error) error {
	return v.quarantine(ctx, m, claim, eks, err, false)
}

func (v *Verifier) quarantine(ctx context.Context, m *Machine, claim protocol.Machine, eks []VerifiedEK, err error, check bool) error {
	reason := reasonOf(err)
	if reason == reasonInternal || reason == reasonSession {
		return err
	}
	verdict := protocol.VerdictQuarantine
	rec := v.baseRecord(*m, claim, eks)
	if prev, ok, _ := v.Store.Record(m.Name); ok {
		rec.AttestedAt = prev.AttestedAt
		if len(eks) == 0 {
			rec.UUID, rec.EKHashes, rec.EKIssuers, rec.RSAEKCert, rec.Confirmed = prev.UUID, prev.EKHashes, prev.EKIssuers, prev.RSAEKCert, prev.Confirmed
		}
		rec.ProvenEKs, rec.EKProven = prev.ProvenEKs, prev.EKProven
	}
	rec.Status = StatusQuarantined
	rec.Reason = reason
	rec.Detail = []string{err.Error()}
	rec.check = check
	if serr := v.Store.Save(rec, nil); serr != nil {
		v.Log.Error("record refusal", "machine", m.Name, "err", serr)
	}
	v.finish(ctx, rec, verdict, reason, err)
	return err
}

func (v *Verifier) finish(ctx context.Context, rec Record, verdict, reason string, err error) {
	entry := map[string]any{"time": v.Now(), "machine": rec.Machine, "serial": rec.Serial, "verdict": verdict, "ek_hashes": rec.EKHashes}
	audit := AuditEntry{Event: auditVerdict, Node: rec.Machine, Serial: rec.Serial, Class: rec.Class, Status: verdict}
	switch {
	case rec.check:
		audit.Event = auditCheck
	case rec.Renewed:
		audit.Event = auditRenew
	}
	if err != nil {
		entry["reason"] = reason
		entry["detail"] = err.Error()
		audit.Reason = err.Error()
		v.Log.Warn("attestation refused", "machine", rec.Machine, "verdict", verdict, "reason", reason, "err", err)
	} else {
		entry["ldevid_serial"] = rec.LDevIDSerial
		entry["lak_serial"] = rec.LAKSerial
		entry["boot_applications"] = rec.BootApplications
		v.Log.Info("attestation passed", "machine", rec.Machine, "renewed", rec.Renewed, "ldevid_serial", rec.LDevIDSerial, "lak_serial", rec.LAKSerial)
	}
	if jerr := v.Store.Journal(entry); jerr != nil {
		v.Log.Error("journal", "err", jerr)
	}
	v.Audit.Emit(audit)
	v.count(verdict, reason)
	v.record(ctx, rec)
	v.changed()
}

func (v *Verifier) record(ctx context.Context, rec Record) {
	for _, r := range v.Recorders {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		if err := r.Record(ctx, rec); err != nil {
			v.Log.Warn("recorder failed", "machine", rec.Machine, "status", rec.Status, "err", err)
		}
		cancel()
	}
}

func (v *Verifier) count(verdict, reason string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.verdicts == nil {
		v.verdicts = map[[2]string]uint64{}
	}
	v.verdicts[[2]string{verdict, reason}]++
}

func (v *Verifier) changed() {
	if v.OnChange == nil {
		return
	}
	v.changeMu.Lock()
	if v.changePending {
		v.changeMu.Unlock()
		return
	}
	v.changePending = true
	v.changeMu.Unlock()
	run := func() {
		v.changeMu.Lock()
		v.changePending = false
		v.changeMu.Unlock()
		v.OnChange()
	}
	after := v.AfterFunc
	if after == nil {
		after = func(d time.Duration, f func()) { time.AfterFunc(d, f) }
	}
	after(cmp.Or(v.ChangeEvery, 5*time.Second), run)
}

func (v *Verifier) Verdicts() map[[2]string]uint64 {
	v.mu.Lock()
	defer v.mu.Unlock()
	return maps.Clone(v.verdicts)
}
