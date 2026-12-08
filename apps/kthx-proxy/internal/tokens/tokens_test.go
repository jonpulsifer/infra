package tokens

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestFileSourceCachesAndReloadsOnChange(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "token")
	if err := os.WriteFile(path, []byte("tok-1\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	now := time.Unix(1000, 0)
	src := NewFileSource(path)
	src.now = func() time.Time { return now }

	got, err := src.Token()
	if err != nil {
		t.Fatalf("Token() error = %v", err)
	}
	if got != "tok-1" {
		t.Fatalf("got %q, want tok-1", got)
	}

	if err := os.WriteFile(path, []byte("tok-2-rotated\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	later := now.Add(2 * time.Second)
	if err := os.Chtimes(path, later, later); err != nil {
		t.Fatal(err)
	}

	got, err = src.Token()
	if err != nil {
		t.Fatalf("Token() after rotation error = %v", err)
	}
	if got != "tok-2-rotated" {
		t.Fatalf("got %q, want tok-2-rotated", got)
	}
}

func TestFileSourceRejectsEmpty(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "token")
	if err := os.WriteFile(path, []byte("   \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	src := NewFileSource(path)
	if _, err := src.Token(); err == nil {
		t.Fatal("expected error for empty token file")
	}
}
