package attest

import (
	"cmp"
	"crypto/sha1"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jonpulsifer/infra/apps/fleetd/protocol"
)

type Record struct {
	Machine          string            `json:"machine"`
	Serial           string            `json:"serial"`
	UUID             string            `json:"uuid,omitempty"`
	MAC              string            `json:"mac,omitempty"`
	Status           string            `json:"status"`
	Reason           string            `json:"reason,omitempty"`
	Detail           []string          `json:"detail,omitempty"`
	EKHashes         map[string]string `json:"ek_hashes,omitempty"`
	EKIssuers        []string          `json:"ek_issuers,omitempty"`
	Class            string            `json:"class,omitempty"`
	Model            string            `json:"model,omitempty"`
	SKU              string            `json:"sku,omitempty"`
	BIOS             string            `json:"bios,omitempty"`
	Renewed          bool              `json:"renewed,omitempty"`
	EKProven         bool              `json:"ek_proven,omitempty"`
	ProvenEKs        map[string]string `json:"proven_eks,omitempty"`
	RSAEKCert        bool              `json:"rsa_ek_cert"`
	LDevIDSerial     string            `json:"ldevid_serial,omitempty"`
	RetiredAt        time.Time         `json:"retired_at,omitzero"`
	LDevIDNotAfter   time.Time         `json:"ldevid_not_after,omitzero"`
	LDevIDNotBefore  time.Time         `json:"ldevid_not_before,omitzero"`
	LAKSerial        string            `json:"lak_serial,omitempty"`
	AttestedAt       time.Time         `json:"attested_at,omitzero"`
	Confirmed        bool              `json:"confirmed,omitempty"`
	NVIndexes        []uint32          `json:"nv_indexes,omitempty"`
	BootApplications []string          `json:"boot_applications,omitempty"`
	Boot             bootFacts         `json:"boot,omitzero"`
	UpdatedAt        time.Time         `json:"updated_at"`
	CheckedAt        time.Time         `json:"checked_at,omitzero"`
	PCR0Changed      bool              `json:"pcr0_changed,omitempty"`
	CheckFailed      string            `json:"check_failed,omitempty"`

	unquarantined bool
	check         bool
	pcr0          *pcr0Seen
	approved      map[string]string
	Network       *protocol.Network `json:"network,omitempty"`
}

const (
	StatusAttested    = "attested"
	StatusQuarantined = "quarantined"
	StatusPending     = "pending-approval"
	StatusRetired     = "retired"
)

func (r Record) provenHashes() map[string]string {
	if r.Status == StatusRetired {
		return nil
	}
	if len(r.ProvenEKs) > 0 {
		return r.ProvenEKs
	}
	if r.EKProven {
		return r.EKHashes
	}
	return nil
}

func (r Record) Issued() bool { return r.Status == StatusAttested }

type Store struct {
	dir        string
	mu         sync.Mutex
	PendingMax int
	UnknownMax int
	JournalMax int64
}

const (
	defaultPendingMax = 50
	defaultUnknownMax = 10
	defaultJournalMax = 64 << 20
)

const (
	fileLDevIDCert = "ldevid.crt"
	fileLAKCert    = "lak.crt"
	fileChain      = "chain.pem"
	fileLDevIDPub  = "ldevid.pub"
	fileLDevIDPriv = "ldevid.priv"
	fileAKPub      = "ak.pub"
	fileAKPriv     = "ak.priv"
)

var ServedFiles = []string{fileLDevIDCert, fileLAKCert, fileChain, fileLDevIDPub, fileLDevIDPriv, fileAKPub, fileAKPriv}

func OpenStore(dir string) (*Store, error) {
	if err := os.MkdirAll(filepath.Join(dir, "machines"), 0o750); err != nil {
		return nil, err
	}
	return &Store{dir: dir}, nil
}

func (s *Store) machineDir(name string) (string, error) {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) || strings.ContainsRune(name, 0) {
		return "", fmt.Errorf("machine name %q is not one path element", name)
	}
	return filepath.Join(s.dir, "machines", name), nil
}

func writeAtomic(path string, b []byte, mode fs.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func (s *Store) Record(name string) (Record, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.record(name)
}

func (s *Store) record(name string) (Record, bool, error) {
	dir, err := s.machineDir(name)
	if err != nil {
		return Record{}, false, err
	}
	b, err := os.ReadFile(filepath.Join(dir, "record.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return Record{}, false, nil
	}
	if err != nil {
		return Record{}, false, err
	}
	var r Record
	if err := json.Unmarshal(b, &r); err != nil {
		return Record{}, false, fmt.Errorf("record of %s: %w", name, err)
	}
	return r, true, nil
}

func (s *Store) Save(r Record, files map[string][]byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	dir, err := s.machineDir(r.Machine)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	names := make([]string, 0, len(files))
	for n := range files {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		if !slices.Contains(ServedFiles, n) {
			return fmt.Errorf("unexpected file %s", n)
		}
		if err := writeAtomic(filepath.Join(dir, n), files[n], 0o640); err != nil {
			return err
		}
	}
	b, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(filepath.Join(dir, "record.json"), append(b, '\n'), 0o640)
}

func (r Record) IssuedAt() time.Time {
	if !r.LDevIDNotBefore.IsZero() {
		return r.LDevIDNotBefore
	}
	return r.AttestedAt
}

func (s *Store) RetireOthers(serial, keep string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	recs, err := s.records()
	if err != nil {
		return err
	}
	for _, old := range recs {
		if old.Machine == keep || serialKey(old.Serial) != serialKey(serial) {
			continue
		}
		oldDir, err := s.machineDir(old.Machine)
		if err != nil {
			return err
		}
		if err := os.RemoveAll(oldDir); err != nil {
			return fmt.Errorf("retire %s's old record: %w", old.Machine, err)
		}
	}
	return nil
}

func (s *Store) Retire(serial string, at time.Time) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	recs, err := s.records()
	if err != nil {
		return 0, err
	}
	n := 0
	for _, r := range recs {
		if serialKey(r.Serial) != serialKey(serial) || r.Status == StatusRetired {
			continue
		}
		r.Status, r.RetiredAt, r.UpdatedAt = StatusRetired, at, at
		r.Confirmed = false
		dir, err := s.machineDir(r.Machine)
		if err != nil {
			return n, err
		}
		b, err := json.MarshalIndent(r, "", "  ")
		if err != nil {
			return n, err
		}
		if err := writeAtomic(filepath.Join(dir, "record.json"), append(b, '\n'), 0o640); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

type Pending struct {
	Serial    string            `json:"serial"`
	Machine   string            `json:"machine,omitempty"`
	MAC       string            `json:"mac,omitempty"`
	UUID      string            `json:"uuid,omitempty"`
	EKHashes  map[string]string `json:"ek_hashes"`
	EKIssuers []string          `json:"ek_issuers,omitempty"`
	Detail    string            `json:"detail,omitempty"`
	Unknown   bool              `json:"unknown,omitempty"`
	UpdatedAt time.Time         `json:"updated_at"`
}

func (p Pending) sameClaim(o Pending) bool {
	p.UpdatedAt, o.UpdatedAt = time.Time{}, time.Time{}
	return reflect.DeepEqual(p, o)
}

func (s *Store) pendingPath(serial string) string {
	return filepath.Join(s.dir, "pending", serialSlug(serial)+".json")
}

func (s *Store) SavePending(p Pending) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(filepath.Join(s.dir, "pending"), 0o750); err != nil {
		return err
	}
	p.Serial = serialKey(p.Serial)
	limit := cmp.Or(s.PendingMax, defaultPendingMax)
	if p.Unknown {
		limit = cmp.Or(s.UnknownMax, defaultUnknownMax)
	}
	existing, err := s.pendings()
	if err != nil {
		return err
	}
	others := existing[:0]
	for _, e := range existing {
		if serialKey(e.Serial) != p.Serial && e.Unknown == p.Unknown {
			others = append(others, e)
		}
	}
	sort.Slice(others, func(i, j int) bool { return others[i].UpdatedAt.Before(others[j].UpdatedAt) })
	for len(others) >= limit {
		if err := os.Remove(s.pendingPath(others[0].Serial)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		others = others[1:]
	}
	b, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(s.pendingPath(p.Serial), append(b, '\n'), 0o640)
}

func (s *Store) Pending(serial string) (Pending, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := os.ReadFile(s.pendingPath(serial))
	if errors.Is(err, fs.ErrNotExist) {
		return Pending{}, false, nil
	}
	if err != nil {
		return Pending{}, false, err
	}
	var p Pending
	if err := json.Unmarshal(b, &p); err != nil {
		return Pending{}, false, fmt.Errorf("pending %s: %w", serial, err)
	}
	if serialKey(p.Serial) != serialKey(serial) {
		return Pending{}, false, nil
	}
	return p, true, nil
}

func (s *Store) Pendings() ([]Pending, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pendings()
}

func (s *Store) pendings() ([]Pending, error) {
	entries, err := os.ReadDir(filepath.Join(s.dir, "pending"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []Pending
	for _, e := range entries {
		b, err := os.ReadFile(filepath.Join(s.dir, "pending", e.Name()))
		if err != nil {
			return nil, err
		}
		var p Pending
		if err := json.Unmarshal(b, &p); err != nil {
			return nil, fmt.Errorf("pending %s: %w", e.Name(), err)
		}
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Serial < out[j].Serial })
	return out, nil
}

func (s *Store) ClearPending(serial string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.Remove(s.pendingPath(serial)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func (s *Store) File(name, file string) ([]byte, error) {
	if !slices.Contains(ServedFiles, file) {
		return nil, fs.ErrNotExist
	}
	dir, err := s.machineDir(name)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(filepath.Join(dir, file))
}

func (s *Store) HasFiles(name string) bool {
	for _, f := range ServedFiles {
		if _, err := s.File(name, f); err != nil {
			return false
		}
	}
	return true
}

func (s *Store) RecordBySerial(serial string) (Record, bool, error) {
	recs, err := s.Records()
	if err != nil {
		return Record{}, false, err
	}
	var out Record
	found := false
	for _, r := range recs {
		if serialKey(r.Serial) == serialKey(serial) && (!found || r.UpdatedAt.After(out.UpdatedAt)) {
			out, found = r, true
		}
	}
	return out, found, nil
}

func (s *Store) Records() ([]Record, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.records()
}

func (s *Store) records() ([]Record, error) {
	entries, err := os.ReadDir(filepath.Join(s.dir, "machines"))
	if err != nil {
		return nil, err
	}
	var out []Record
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		r, ok, err := s.record(e.Name())
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, r)
		}
	}
	return out, nil
}

type Identity struct {
	Machine     string
	Fingerprint string
	NotAfter    time.Time
	EKHashes    []string
}

func (s *Store) Identities() ([]Identity, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	recs, err := s.records()
	if err != nil {
		return nil, err
	}
	out := make([]Identity, 0, len(recs))
	for _, r := range recs {
		id := Identity{Machine: r.Machine}
		for _, h := range r.EKHashes {
			id.EKHashes = append(id.EKHashes, h)
		}
		sort.Strings(id.EKHashes)
		dir, err := s.machineDir(r.Machine)
		if err != nil {
			return nil, err
		}
		b, err := os.ReadFile(filepath.Join(dir, fileLDevIDCert))
		if errors.Is(err, fs.ErrNotExist) {
			out = append(out, id)
			continue
		}
		if err != nil {
			return nil, err
		}
		block, _ := pem.Decode(b)
		if block == nil {
			return nil, fmt.Errorf("%s's LDevID holds no PEM block", r.Machine)
		}
		cert, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("%s's LDevID: %w", r.Machine, err)
		}
		sum := sha1.Sum(cert.Raw)
		id.Fingerprint, id.NotAfter = hex.EncodeToString(sum[:]), cert.NotAfter
		out = append(out, id)
	}
	return out, nil
}

func (s *Store) Journal(entry any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := json.Marshal(entry)
	if err != nil {
		return err
	}
	b = append(b, '\n')
	path := filepath.Join(s.dir, "verdicts.jsonl")
	if limit := cmp.Or(s.JournalMax, defaultJournalMax); limit > 0 {
		if fi, err := os.Stat(path); err == nil && fi.Size() > 0 && fi.Size()+int64(len(b)) > limit {
			if err := os.Rename(path, path+".1"); err != nil {
				return err
			}
		}
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o640)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
