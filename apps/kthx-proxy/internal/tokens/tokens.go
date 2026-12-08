package tokens

import (
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
)

type Source interface {
	Token() (string, error)
}

type StaticSource string

func (s StaticSource) Token() (string, error) {
	if s == "" {
		return "", fmt.Errorf("static token is empty")
	}
	return string(s), nil
}

type FileSource struct {
	path string
	ttl  time.Duration
	now  func() time.Time

	mu      sync.Mutex
	cached  string
	modTime time.Time
	size    int64
	readAt  time.Time
}

func NewFileSource(path string) *FileSource {
	return &FileSource{
		path: path,
		ttl:  30 * time.Second,
		now:  time.Now,
	}
}

func (f *FileSource) Token() (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	info, err := os.Stat(f.path)
	if err != nil {
		return "", fmt.Errorf("stat token %s: %w", f.path, err)
	}
	now := f.now()
	if f.cached != "" &&
		info.ModTime().Equal(f.modTime) &&
		info.Size() == f.size &&
		now.Sub(f.readAt) < f.ttl {
		return f.cached, nil
	}

	raw, err := os.ReadFile(f.path)
	if err != nil {
		return "", fmt.Errorf("read token %s: %w", f.path, err)
	}
	tok := strings.TrimSpace(string(raw))
	if tok == "" {
		return "", fmt.Errorf("token file %s is empty", f.path)
	}
	f.cached = tok
	f.modTime = info.ModTime()
	f.size = info.Size()
	f.readAt = now
	return tok, nil
}
