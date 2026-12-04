package fleet

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const JoinGroup = "system:bootstrappers:nodes"

const JoinTokenGrace = 4 * time.Hour

const JoinTokenMaxLifetime = 8 * time.Hour

const joinTokenNamespace = "kube-system"

const joinLedgerFile = "join-tokens.json"

var joinTokenPattern = regexp.MustCompile(`^[a-z0-9]{6}\.[a-z0-9]{16}$`)

type JoinTokens interface {
	Mint(ctx context.Context, node string, expires time.Time) (string, error)
}

func JoinTokenID(node string) string {
	const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz"
	sum := sha256.Sum256([]byte("fleetd-join/" + node))
	id := make([]byte, 6)
	for i := range id {
		id[i] = alphabet[int(sum[i])%len(alphabet)]
	}
	return string(id)
}

func joinTokenSecretName(node string) string { return "bootstrap-token-" + JoinTokenID(node) }

func (c *Cluster) Mint(ctx context.Context, node string, expires time.Time) (string, error) {
	id := JoinTokenID(node)
	secret := strings.ToLower(rand.Text())[:16]
	name := joinTokenSecretName(node)
	s := map[string]any{
		"apiVersion": "v1",
		"kind":       "Secret",
		"metadata": map[string]any{
			"name":      name,
			"namespace": joinTokenNamespace,
			"labels":    map[string]string{ManagedLabel: FieldManager, NodeLabel: node},
		},
		"type": "bootstrap.kubernetes.io/token",
		"stringData": map[string]string{
			"description":                    fmt.Sprintf("fleetd: %s's install config; it joins the node once", node),
			"token-id":                       id,
			"token-secret":                   secret,
			"expiration":                     expires.UTC().Format(time.RFC3339),
			"usage-bootstrap-authentication": "true",
			"auth-extra-groups":              JoinGroup,
		},
	}
	var created struct {
		Metadata struct {
			CreationTimestamp time.Time `json:"creationTimestamp"`
		} `json:"metadata"`
	}
	base := "/api/v1/namespaces/" + joinTokenNamespace + "/secrets"
	err := c.do(ctx, http.MethodPost, base, "application/json", s, &created)
	if errors.Is(err, ErrConflict) {
		if err = c.do(ctx, http.MethodDelete, base+"/"+name, "", nil, nil); err == nil || errors.Is(err, ErrNotFound) {
			err = c.do(ctx, http.MethodPost, base, "application/json", s, &created)
		}
	}
	if err != nil {
		return "", fmt.Errorf("bootstrap token %s: %w", name, err)
	}
	if err := c.Ledger.Put(node, JoinRecord{ID: id, Created: created.Metadata.CreationTimestamp, Expires: expires.UTC().Truncate(time.Second)}); err != nil {
		return "", fmt.Errorf("record bootstrap token %s: %w", name, err)
	}
	return id + "." + secret, nil
}

type JoinRecord struct {
	ID       string    `json:"id"`
	Created  time.Time `json:"created"`
	Expires  time.Time `json:"expires"`
	Approved string    `json:"approved,omitempty"`
}

type JoinLedger struct {
	File string

	mu      sync.Mutex
	loaded  bool
	records map[string]JoinRecord
}

func (l *JoinLedger) load() error {
	if l.loaded {
		return nil
	}
	l.records = map[string]JoinRecord{}
	if l.File != "" {
		b, err := os.ReadFile(l.File)
		switch {
		case errors.Is(err, os.ErrNotExist):
		case err != nil:
			return err
		default:
			if err := json.Unmarshal(b, &l.records); err != nil {
				return fmt.Errorf("%s: %w", l.File, err)
			}
		}
		now := time.Now()
		for node, r := range l.records {
			if !now.Before(r.Expires) {
				delete(l.records, node)
			}
		}
	}
	l.loaded = true
	return nil
}

func (l *JoinLedger) save() error {
	if l.File == "" {
		return nil
	}
	b, err := json.Marshal(l.records)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(l.File), 0o700); err != nil {
		return err
	}
	return writeAtomic(l.File, b)
}

func (l *JoinLedger) Put(node string, r JoinRecord) error {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.load(); err != nil {
		return err
	}
	l.records[node] = r
	return l.save()
}

func (l *JoinLedger) Get(node string) (JoinRecord, bool, error) {
	if l == nil {
		return JoinRecord{}, false, nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.load(); err != nil {
		return JoinRecord{}, false, err
	}
	r, ok := l.records[node]
	return r, ok, nil
}

func (l *JoinLedger) MarkApproved(node, csr string) error {
	if l == nil {
		return errors.New("fleetd keeps no record of its bootstrap tokens")
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.load(); err != nil {
		return err
	}
	r, ok := l.records[node]
	if !ok {
		return fmt.Errorf("fleetd holds no bootstrap token for %s", node)
	}
	r.Approved = csr
	l.records[node] = r
	return l.save()
}

func (l *JoinLedger) Drop(node string) error {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.load(); err != nil {
		return err
	}
	if _, ok := l.records[node]; !ok {
		return nil
	}
	delete(l.records, node)
	return l.save()
}
