package fleet

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const NetbootLink = "netboot-not-allowed"

var macName = regexp.MustCompile(`^[0-9a-f]{2}(:[0-9a-f]{2}){5}$`)

type TFTPLinks struct {
	Dir    string
	Target string
}

func (t *TFTPLinks) Sync(macs []string) error {
	want := map[string]bool{}
	var errs []error
	for _, m := range macs {
		m = strings.ToLower(m)
		if !macName.MatchString(m) {
			errs = append(errs, fmt.Errorf("tftp link: %q is not a MAC", m))
			continue
		}
		want[m] = true
		if err := t.ensure(m); err != nil {
			errs = append(errs, fmt.Errorf("tftp link %s: %w", m, err))
		}
	}
	entries, err := os.ReadDir(t.Dir)
	if err != nil {
		return errors.Join(append(errs, err)...)
	}
	for _, e := range entries {
		if !e.IsDir() || !macName.MatchString(e.Name()) || want[e.Name()] {
			continue
		}
		dir := filepath.Join(t.Dir, e.Name())
		link := filepath.Join(dir, NetbootLink)
		if fi, err := os.Lstat(link); err == nil && fi.Mode()&os.ModeSymlink != 0 {
			if err := os.Remove(link); err != nil {
				errs = append(errs, fmt.Errorf("tftp link %s: %w", e.Name(), err))
				continue
			}
		}
		_ = os.Remove(dir)
	}
	return errors.Join(errs...)
}

func (t *TFTPLinks) ensure(mac string) error {
	dir := filepath.Join(t.Dir, mac)
	if err := os.Mkdir(dir, 0o755); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	if err := os.Chmod(dir, 0o755); err != nil {
		return err
	}
	link := filepath.Join(dir, NetbootLink)
	if got, err := os.Readlink(link); err == nil && got == t.Target {
		return nil
	}
	tmp := link + ".tmp"
	_ = os.Remove(tmp)
	if err := os.Symlink(t.Target, tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, link); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
