package fleet

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type Run struct {
	Node               string    `json:"node"`
	Action             string    `json:"action"`
	Attempt            int       `json:"attempt,omitempty"`
	Supersedes         string    `json:"supersedes,omitempty"`
	BootedAt           time.Time `json:"booted_at,omitzero"`
	BootOffRequested   bool      `json:"boot_off_requested,omitempty"`
	Booted             bool      `json:"booted,omitempty"`
	BootFailed         string    `json:"boot_failed,omitempty"`
	Recorded           bool      `json:"recorded,omitempty"`
	PowerWaitStartedAt time.Time `json:"power_wait_started_at,omitzero"`
	StopAt             time.Time `json:"stop_at,omitzero"`
	Stop               string    `json:"stop,omitempty"`
	StopReason         string    `json:"stop_reason,omitempty"`
}

func (r Run) pending() bool { return !r.BootedAt.IsZero() && !r.Booted && r.BootFailed == "" }

func (r Run) attempt() int { return max(r.Attempt, 1) }

type Runs struct {
	File string

	mu     sync.Mutex
	runs   map[string]Run
	loaded bool
}

func (s *Runs) load() error {
	if s.loaded {
		return nil
	}
	s.runs = map[string]Run{}
	b, err := os.ReadFile(s.File)
	if errors.Is(err, os.ErrNotExist) {
		s.loaded = true
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, &s.runs); err != nil {
		return fmt.Errorf("%s: %w", s.File, err)
	}
	s.loaded = true
	return nil
}

func (s *Runs) save() error {
	b, err := json.MarshalIndent(s.runs, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(filepath.Dir(s.File), "."+filepath.Base(s.File)+".tmp")
	if err := os.WriteFile(tmp, append(b, '\n'), 0o640); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.File); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func (s *Runs) Get(name string) (Run, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return Run{}, false, err
	}
	r, ok := s.runs[name]
	return r, ok, nil
}

func (s *Runs) Put(name string, r Run) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	s.runs[name] = r
	return s.save()
}

func (s *Runs) Latest(node string) (string, Run, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return "", Run{}, false, err
	}
	var newest string
	for name, r := range s.runs {
		if r.Node == node && !r.BootedAt.IsZero() && (newest == "" || r.BootedAt.After(s.runs[newest].BootedAt)) {
			newest = name
		}
	}
	r, ok := s.runs[newest]
	return newest, r, ok, nil
}

func (s *Runs) Prune(keep func(name string, run Run) bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	changed := false
	for name := range s.runs {
		if !keep(name, s.runs[name]) {
			delete(s.runs, name)
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return s.save()
}
