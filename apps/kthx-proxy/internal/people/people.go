package people

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/tokens"
)

type Person struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Logins     []string `json:"logins"`
	Profile    string   `json:"profile"`
	CrewAdmin  *bool    `json:"crewAdmin,omitempty"`
	Admin      *bool    `json:"admin,omitempty"`
	SuperAdmin bool     `json:"superAdmin,omitempty"`
}

type document struct {
	People []Person `json:"people"`
}

type Registry struct {
	people        []Person
	byLogin       map[string]Person
	hasExplicitAd bool
	fileOwner     string
}

func Parse(data []byte) (*Registry, error) {
	var doc document
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("parse people json: %w", err)
	}
	byLogin := make(map[string]Person)
	ids := make(map[string]bool)
	hasExplicit := false
	for _, p := range doc.People {
		if p.ID == "" || ids[p.ID] || p.Name == "" || len(p.Logins) == 0 {
			return nil, fmt.Errorf("invalid person entry %q", p.ID)
		}
		ids[p.ID] = true
		if p.Admin != nil && *p.Admin {
			hasExplicit = true
		}
		for _, raw := range p.Logins {
			login := normalize(raw)
			if login == "" {
				continue
			}
			if _, exists := byLogin[login]; exists {
				return nil, fmt.Errorf("duplicate login %q", login)
			}
			byLogin[login] = p
		}
	}
	return &Registry{
		people:        doc.People,
		byLogin:       byLogin,
		hasExplicitAd: hasExplicit,
	}, nil
}

func LoadFile(path string) (*Registry, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read people file %s: %w", path, err)
	}
	return Parse(data)
}

func (r *Registry) LookupLogin(login string) (Person, bool) {
	if r == nil {
		return Person{}, false
	}
	p, ok := r.byLogin[normalize(login)]
	return p, ok
}

func (r *Registry) ResolveVerifiedLogin(login string) (personID string, admin, ok bool) {
	p, found := r.LookupLogin(login)
	if !found || strings.TrimSpace(p.ID) == "" {
		return "", false, false
	}
	if p.CrewAdmin != nil {
		return p.ID, *p.CrewAdmin, true
	}
	return p.ID, p.hasExplicitAdminGrant(), true
}

func (r *Registry) ResolveBoundVerifiedLogin(login, expectedPersonID string) (admin, ok bool) {
	personID, admin, ok := r.ResolveVerifiedLogin(login)
	if !ok || personID != expectedPersonID {
		return false, false
	}
	return admin, true
}

func (p Person) hasExplicitAdminGrant() bool {
	return p.SuperAdmin || (p.Admin != nil && *p.Admin)
}

func (r *Registry) IsAdmin(p Person) bool {
	if r != nil && r.fileOwner != "" {
		owner, ok := r.LookupLogin(r.fileOwner)
		return (ok && owner.ID == p.ID) || p.hasExplicitAdminGrant()
	}
	if p.Admin != nil {
		return *p.Admin
	}
	if r != nil && r.hasExplicitAd {
		return false
	}
	return p.Profile == "operator"
}

func (r *Registry) PrimaryAdmin() (Person, bool) {
	if r == nil {
		return Person{}, false
	}
	for _, p := range r.people {
		if r.IsAdmin(p) {
			return p, true
		}
	}
	return Person{}, false
}

func normalize(login string) string {
	return strings.ToLower(strings.TrimSpace(login))
}

type Store struct {
	file        string
	fileOwner   string
	url         string
	tokenSource tokens.Source
	client      *http.Client
	now         func() time.Time
	refreshTTL  time.Duration
	missWait    time.Duration

	mu        sync.RWMutex
	registry  *Registry
	remote    bool
	loadedAt  time.Time
	lastFetch time.Time
}

type StoreOption func(*Store)

func WithFileOwner(login string) StoreOption {
	return func(s *Store) { s.fileOwner = normalize(login) }
}

func WithHTTPClient(c *http.Client) StoreOption {
	return func(s *Store) {
		s.client = c
	}
}

func NewStore(file, url string, tokenSource tokens.Source, opts ...StoreOption) *Store {
	s := &Store{
		file:        strings.TrimSpace(file),
		url:         strings.TrimSpace(url),
		tokenSource: tokenSource,
		client:      &http.Client{Timeout: 5 * time.Second},
		now:         time.Now,
		refreshTTL:  60 * time.Second,
		missWait:    10 * time.Second,
	}
	for _, opt := range opts {
		opt(s)
	}
	return s
}

func (s *Store) Ready() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.registry != nil
}

func (s *Store) Refresh(ctx context.Context) error {
	var reg *Registry
	var err error
	if s.url != "" {
		reg, err = s.fetchRemote(ctx)
	}
	remote := reg != nil
	if reg == nil && s.file != "" {
		var fileErr error
		reg, fileErr = LoadFile(s.file)
		if reg != nil {
			reg.fileOwner = s.fileOwner
		}
		if fileErr != nil && err == nil {
			err = fileErr
		}
	}
	if reg == nil {
		if err == nil {
			return fmt.Errorf("no people source configured")
		}
		return err
	}
	s.mu.Lock()
	s.registry = reg
	s.remote = remote
	now := s.now()
	s.loadedAt = now
	s.lastFetch = now
	s.mu.Unlock()
	return nil
}

func (s *Store) Lookup(ctx context.Context, login string) (Person, bool, bool) {
	s.mu.RLock()
	reg := s.registry
	loadedAt := s.loadedAt
	lastFetch := s.lastFetch
	s.mu.RUnlock()

	now := s.now()
	if reg == nil || (s.url != "" && now.Sub(loadedAt) >= s.refreshTTL && now.Sub(lastFetch) >= s.missWait) {
		if err := s.tryRefresh(ctx); err == nil {
			s.mu.RLock()
			reg = s.registry
			s.mu.RUnlock()
		}
	}
	if reg == nil {
		return Person{}, false, false
	}
	if p, ok := reg.LookupLogin(login); ok {
		return p, reg.IsAdmin(p), true
	}
	if s.url != "" && now.Sub(lastFetch) >= s.missWait {
		if err := s.tryRefresh(ctx); err == nil {
			s.mu.RLock()
			reg = s.registry
			s.mu.RUnlock()
			if p, ok := reg.LookupLogin(login); ok {
				return p, reg.IsAdmin(p), true
			}
		}
	}
	return Person{}, false, false
}

func (s *Store) LookupCrew(ctx context.Context, login, expectedID string) (Person, bool, bool) {
	_, _, _ = s.Lookup(ctx, login)
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.registry == nil || (s.url != "" && (!s.remote || s.now().Sub(s.loadedAt) >= s.refreshTTL)) {
		return Person{}, false, false
	}
	p, found := s.registry.LookupLogin(login)
	if !found || (s.remote && p.CrewAdmin == nil) {
		return Person{}, false, false
	}
	if expectedID == "" {
		_, admin, ok := s.registry.ResolveVerifiedLogin(login)
		return p, admin, ok
	}
	admin, ok := s.registry.ResolveBoundVerifiedLogin(login, expectedID)
	return p, admin, ok
}

func (s *Store) PrimaryAdmin(ctx context.Context) (Person, bool) {
	s.mu.RLock()
	reg := s.registry
	loadedAt := s.loadedAt
	lastFetch := s.lastFetch
	s.mu.RUnlock()

	now := s.now()
	if reg == nil || (s.url != "" && now.Sub(loadedAt) >= s.refreshTTL && now.Sub(lastFetch) >= s.missWait) {
		if err := s.tryRefresh(ctx); err == nil {
			s.mu.RLock()
			reg = s.registry
			s.mu.RUnlock()
		}
	}
	if reg == nil {
		return Person{}, false
	}
	return reg.PrimaryAdmin()
}

func (s *Store) tryRefresh(ctx context.Context) error {
	s.mu.Lock()
	s.lastFetch = s.now()
	s.mu.Unlock()
	return s.Refresh(ctx)
}

func (s *Store) fetchRemote(ctx context.Context) (*Registry, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.url, nil)
	if err != nil {
		return nil, err
	}
	if s.tokenSource != nil {
		tok, err := s.tokenSource.Token()
		if err != nil {
			return nil, fmt.Errorf("people endpoint token: %w", err)
		}
		req.Header.Set("X-Mate-Proxy-Auth", "Bearer "+tok)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("people endpoint returned %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	return Parse(body)
}
