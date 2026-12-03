package fleet

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jonpulsifer/infra/apps/fleetd/classes"
)

var (
	codePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
)

const burnFor = 24 * time.Hour

type Pending struct {
	UUID      string
	Code      string
	Serial    string
	Node      string
	Class     string
	Kind      string
	Workflow  string
	Rendered  time.Time
	TTL       time.Duration
	fetched   time.Time
	withdrawn time.Time
	claimed   bool
}

type pendingJSON struct {
	UUID      string
	Code      string
	Serial    string
	Node      string
	Class     string
	Kind      string
	Workflow  string
	Rendered  time.Time
	TTL       time.Duration
	Fetched   time.Time
	Withdrawn time.Time
}

func (p Pending) MarshalJSON() ([]byte, error) {
	return json.Marshal(pendingJSON{p.UUID, p.Code, p.Serial, p.Node, p.Class, p.Kind, p.Workflow, p.Rendered, p.TTL, p.fetched, p.withdrawn})
}

func (p *Pending) UnmarshalJSON(b []byte) error {
	var j pendingJSON
	if err := json.Unmarshal(b, &j); err != nil {
		return err
	}
	*p = Pending{UUID: j.UUID, Code: j.Code, Serial: j.Serial, Node: j.Node, Class: j.Class, Kind: j.Kind, Workflow: j.Workflow, Rendered: j.Rendered, TTL: j.TTL, fetched: j.Fetched, withdrawn: j.Withdrawn}
	return nil
}

func (p Pending) FetchedAt() time.Time { return p.fetched }

func (p Pending) WithdrawnAt() time.Time { return p.withdrawn }

func (p Pending) expired(now time.Time) bool { return now.Sub(p.Rendered) > p.TTL }

func (p Pending) what() string {
	switch {
	case p.Kind == classes.PayloadCloudInit:
		return "cloud-init seed"
	case SeedKind(p.Kind):
		return "seed"
	}
	return "Talos config"
}

func (p Pending) contentType() string {
	switch {
	case p.Kind == classes.PayloadCloudInit:
		return "application/x-tar"
	case SeedKind(p.Kind):
		return "application/json"
	}
	return "text/yaml"
}

type Served struct {
	At       time.Time
	Node     string
	Serial   string
	Workflow string
}

type Configs struct {
	Dir string

	mu      sync.Mutex
	pending map[string]Pending
	bytes   map[string][]byte
	burned  map[string]time.Time
	served  map[string]Served
}

type configFile struct {
	Pending Pending `json:"pending"`
	Config  []byte  `json:"config,omitempty"`
}

const (
	burnedFile = "burned.json"
	servedFile = "served.json"
)

func writeAtomic(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func (c *Configs) persist(uuid string) error {
	if c.Dir == "" {
		return nil
	}
	path := filepath.Join(c.Dir, uuid+".json")
	var err error
	if p, ok := c.pending[uuid]; ok {
		var b []byte
		if b, err = json.Marshal(configFile{Pending: p, Config: c.bytes[uuid]}); err == nil {
			err = writeAtomic(path, b)
		}
	} else if rerr := os.Remove(path); rerr != nil && !errors.Is(rerr, os.ErrNotExist) {
		err = rerr
	}
	b, merr := json.Marshal(c.burned)
	if merr == nil {
		merr = writeAtomic(filepath.Join(c.Dir, burnedFile), b)
	}
	s, serr := json.Marshal(c.served)
	if serr == nil {
		serr = writeAtomic(filepath.Join(c.Dir, servedFile), s)
	}
	return errors.Join(err, merr, serr)
}

func (c *Configs) keep(uuid string) {
	if err := c.persist(uuid); err != nil {
		log.Printf("talos-config: keep %s's record: %v", uuid, err)
	}
}

func (c *Configs) Load() error {
	if c.Dir == "" {
		return nil
	}
	if err := os.MkdirAll(c.Dir, 0o700); err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	for name, into := range map[string]any{burnedFile: &c.burned, servedFile: &c.served} {
		if b, err := os.ReadFile(filepath.Join(c.Dir, name)); err == nil {
			if err := json.Unmarshal(b, into); err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	entries, err := os.ReadDir(c.Dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		name := e.Name()
		uuid, ok := strings.CutSuffix(name, ".json")
		if !ok || !uuidPattern.MatchString(uuid) {
			continue
		}
		b, err := os.ReadFile(filepath.Join(c.Dir, name))
		var f configFile
		if err == nil {
			err = json.Unmarshal(b, &f)
		}
		if err != nil || f.Pending.UUID != uuid {
			log.Printf("talos-config: skip %s: %v", name, err)
			continue
		}
		if c.settleCrashedClaim(f.Pending) {
			continue
		}
		c.pending[uuid] = f.Pending
		if f.Pending.fetched.IsZero() {
			c.bytes[uuid] = f.Config
		}
	}
	return nil
}

var ErrBurned = errors.New("the code is spent")

func burnKey(uuid, code string) string {
	h := sha256.Sum256([]byte(uuid + "/" + code))
	return hex.EncodeToString(h[:])
}

func (c *Configs) init() {
	if c.pending == nil {
		c.pending, c.bytes, c.burned = map[string]Pending{}, map[string][]byte{}, map[string]time.Time{}
	}
	if c.served == nil {
		c.served = map[string]Served{}
	}
}

func (c *Configs) burn(uuid, code string, at time.Time) {
	c.burned[burnKey(uuid, code)] = at
	for k, t := range c.burned {
		if at.Sub(t) > burnFor {
			delete(c.burned, k)
		}
	}
	for k, s := range c.served {
		if at.Sub(s.At) > burnFor {
			delete(c.served, k)
		}
	}
}

func (c *Configs) Put(p Pending, cfg []byte) error {
	if !uuidPattern.MatchString(p.UUID) || !codePattern.MatchString(p.Code) {
		return errors.New("the uuid or the code is malformed")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	if _, spent := c.burned[burnKey(p.UUID, p.Code)]; spent {
		return ErrBurned
	}
	if old, ok := c.pending[p.UUID]; ok {
		if old.Code == p.Code {
			return ErrBurned
		}
		if old.fetched.IsZero() {
			c.burn(old.UUID, old.Code, p.Rendered)
		}
	}
	p.fetched = time.Time{}
	old, hadOld := c.pending[p.UUID]
	oldBytes := c.bytes[p.UUID]
	c.pending[p.UUID] = p
	c.bytes[p.UUID] = append([]byte(nil), cfg...)
	if err := c.persist(p.UUID); err != nil {
		if hadOld {
			c.pending[p.UUID], c.bytes[p.UUID] = old, oldBytes
		} else {
			delete(c.pending, p.UUID)
			delete(c.bytes, p.UUID)
		}
		return fmt.Errorf("keep the config: %w", err)
	}
	return nil
}

func (c *Configs) Spent(uuid, code string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	_, ok := c.burned[burnKey(uuid, code)]
	return ok
}

func (c *Configs) Get(uuid, code string, now time.Time) (Pending, []byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	p, ok := c.pending[uuid]
	if !ok || p.Code != code || !p.fetched.IsZero() || p.expired(now) {
		return Pending{}, nil, false
	}
	return p, c.bytes[uuid], true
}

func (c *Configs) claim(uuid, code string, now time.Time) (Pending, []byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	p, ok := c.pending[uuid]
	if !ok || p.Code != code || !p.fetched.IsZero() || p.claimed || !p.withdrawn.IsZero() || p.expired(now) {
		return Pending{}, nil, false
	}
	p.claimed = true
	c.pending[uuid] = p
	return p, c.bytes[uuid], true
}

func (c *Configs) unclaim(uuid, code string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	p, ok := c.pending[uuid]
	if !ok || p.Code != code || !p.fetched.IsZero() {
		return false
	}
	if !p.withdrawn.IsZero() {
		delete(c.pending, uuid)
		delete(c.bytes, uuid)
		c.burn(uuid, code, p.withdrawn)
		c.keep(uuid)
		return false
	}
	p.claimed = false
	c.pending[uuid] = p
	return true
}

func (c *Configs) settleCrashedClaim(p Pending) bool {
	if !p.fetched.IsZero() || p.withdrawn.IsZero() {
		return false
	}
	c.burn(p.UUID, p.Code, p.withdrawn)
	c.keep(p.UUID)
	return true
}

type Fetch struct {
	UUID, Code string
	Now        time.Time
	Serves     func(kind string) bool
	Check      func(Pending) Verdict
	Deliver    func(Pending, []byte) error
}

type VerdictKind int

const (
	Wanted VerdictKind = iota
	Gone
	Unavailable
)

type Verdict struct {
	Kind   VerdictKind
	Settle func()
}

type OutcomeKind int

const (
	Absent OutcomeKind = iota
	WrongPath
	Refused
	Unreachable
	Undelivered
	Replaced
	Delivered
)

type Outcome struct {
	Kind    OutcomeKind
	Pending Pending
	Err     error
	Stays   bool
}

func (c *Configs) Serve(f Fetch) Outcome {
	p, cfg, ok := c.claim(f.UUID, f.Code, f.Now)
	if !ok {
		return Outcome{Kind: Absent}
	}
	if !f.Serves(p.Kind) {
		c.unclaim(f.UUID, f.Code)
		return Outcome{Kind: WrongPath, Pending: p}
	}
	switch v := f.Check(p); v.Kind {
	case Gone:
		c.unclaim(f.UUID, f.Code)
		if v.Settle != nil {
			v.Settle()
		}
		return Outcome{Kind: Refused, Pending: p}
	case Unavailable:
		return Outcome{Kind: Unreachable, Pending: p, Stays: c.unclaim(f.UUID, f.Code)}
	}
	if err := f.Deliver(p, cfg); err != nil {
		return Outcome{Kind: Undelivered, Pending: p, Err: err, Stays: c.unclaim(f.UUID, f.Code)}
	}
	served, ok := c.consume(f.UUID, f.Code, f.Now)
	if !ok {
		return Outcome{Kind: Replaced, Pending: p}
	}
	return Outcome{Kind: Delivered, Pending: served}
}

func (c *Configs) consume(uuid, code string, at time.Time) (Pending, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	p, ok := c.pending[uuid]
	if !ok || p.Code != code || !p.fetched.IsZero() {
		return Pending{}, false
	}
	p.fetched, p.claimed = at, false
	c.pending[uuid] = p
	delete(c.bytes, uuid)
	c.served[burnKey(uuid, code)] = Served{At: at, Node: p.Node, Serial: p.Serial, Workflow: p.Workflow}
	c.burn(uuid, code, at)
	c.keep(uuid)
	return p, true
}

func (c *Configs) Served(uuid, code string) (Served, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	s, ok := c.served[burnKey(uuid, code)]
	return s, ok
}

func (c *Configs) Released(p Pending) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	if cur, ok := c.pending[p.UUID]; ok && cur.Code == p.Code && !cur.fetched.IsZero() {
		delete(c.pending, p.UUID)
		c.keep(p.UUID)
	}
}

func (c *Configs) Holds(uuid string) (Pending, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	p, ok := c.pending[uuid]
	return p, ok && p.fetched.IsZero()
}

type Event struct {
	Kind    EventKind
	Pending Pending
	Reason  string
}

type EventKind int

const (
	Expired EventKind = iota + 1
	Withdrawn
	WithdrawnWhileFetching
)

func (c *Configs) Tick(now time.Time) []Event {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	var out []Event
	for uuid, p := range c.pending {
		if p.fetched.IsZero() && !p.claimed && p.expired(now) {
			delete(c.pending, uuid)
			delete(c.bytes, uuid)
			c.burn(p.UUID, p.Code, now)
			c.keep(uuid)
			out = append(out, Event{Kind: Expired, Pending: p})
		}
	}
	return out
}

func (c *Configs) Withdraw(serial string, now time.Time) (ev Event, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	for uuid, p := range c.pending {
		if p.Serial != serial || !p.fetched.IsZero() || !p.withdrawn.IsZero() {
			continue
		}
		if p.claimed {
			p.withdrawn = now
			c.pending[uuid] = p
			c.keep(uuid)
			return Event{Kind: WithdrawnWhileFetching, Pending: p}, true
		}
		delete(c.pending, uuid)
		delete(c.bytes, uuid)
		c.burn(p.UUID, p.Code, now)
		c.keep(uuid)
		return Event{Kind: Withdrawn, Pending: p}, true
	}
	return Event{}, false
}

func (c *Configs) Sweep(now func() time.Time, why func(Pending) string, done func(Event)) {
	for _, p := range c.unread() {
		reason := why(p)
		if reason == "" {
			continue
		}
		if ev, ok := c.Withdraw(p.Serial, now()); ok {
			ev.Reason = reason
			done(ev)
		}
	}
}

func (c *Configs) unread() []Pending {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	var out []Pending
	for _, p := range c.pending {
		if p.fetched.IsZero() && p.withdrawn.IsZero() {
			out = append(out, p)
		}
	}
	return out
}

func (c *Configs) Unreleased() []Pending {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	var out []Pending
	for _, p := range c.pending {
		if !p.fetched.IsZero() {
			out = append(out, p)
		}
	}
	return out
}

func (c *Configs) Stats() (unread int, oldestUnread time.Time, unreleased int, oldestUnreleased time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	for _, p := range c.pending {
		if p.fetched.IsZero() {
			if !p.withdrawn.IsZero() {
				continue
			}
			unread++
			if oldestUnread.IsZero() || p.Rendered.Before(oldestUnread) {
				oldestUnread = p.Rendered
			}
			continue
		}
		unreleased++
		if oldestUnreleased.IsZero() || p.fetched.Before(oldestUnreleased) {
			oldestUnreleased = p.fetched
		}
	}
	return
}
