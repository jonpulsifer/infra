package fleet

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type KeaReservations struct {
	File       string
	Socket     string
	BootFile   string
	Dial       func(network, addr string) (net.Conn, error)
	unreloaded bool
}

type keaReservation struct {
	HWAddress    string `json:"hw-address"`
	IPAddress    string `json:"ip-address"`
	Hostname     string `json:"hostname,omitempty"`
	BootFileName string `json:"boot-file-name,omitempty"`
}

func (k *KeaReservations) Reservations(devices []Device, netboot map[string]bool) ([]keaReservation, error) {
	var out []keaReservation
	var errs []error
	for _, d := range devices {
		if d.MAC == "" || d.Address == "" {
			continue
		}
		mac := strings.ToLower(d.MAC)
		if !macName.MatchString(mac) {
			errs = append(errs, fmt.Errorf("kea reservation %s: %q is not a MAC", d.Name, d.MAC))
			continue
		}
		addr, err := netip.ParseAddr(d.Address)
		if err != nil || !addr.Is4() {
			errs = append(errs, fmt.Errorf("kea reservation %s: %q is not an IPv4 address", d.Name, d.Address))
			continue
		}
		r := keaReservation{HWAddress: mac, IPAddress: addr.String(), Hostname: d.Name}
		if netboot[d.Name] {
			r.BootFileName = k.BootFile
		}
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Hostname < out[j].Hostname })
	if out == nil {
		out = []keaReservation{}
	}
	return out, errors.Join(errs...)
}

func (k *KeaReservations) Netbooting() map[string]bool {
	out := map[string]bool{}
	b, err := os.ReadFile(k.File)
	if err != nil {
		return out
	}
	var reservations []keaReservation
	if err := json.Unmarshal(b, &reservations); err != nil {
		return out
	}
	for _, r := range reservations {
		if r.BootFileName != "" {
			out[r.Hostname] = true
		}
	}
	return out
}

func (k *KeaReservations) Sync(devices []Device, netboot map[string]bool) error {
	reservations, rerr := k.Reservations(devices, netboot)
	body, err := json.MarshalIndent(reservations, "", "  ")
	if err != nil {
		return err
	}
	body = append(body, '\n')
	if old, err := os.ReadFile(k.File); err != nil || !bytes.Equal(old, body) {
		tmp := filepath.Join(filepath.Dir(k.File), "."+filepath.Base(k.File)+".tmp")
		if err := os.WriteFile(tmp, body, 0o640); err != nil {
			return errors.Join(rerr, err)
		}
		if err := os.Rename(tmp, k.File); err != nil {
			_ = os.Remove(tmp)
			return errors.Join(rerr, err)
		}
		k.unreloaded = true
	}
	if k.Socket == "" || !k.unreloaded {
		return rerr
	}
	if err := k.reload(); err != nil {
		return errors.Join(rerr, fmt.Errorf("kea reload: %w", err))
	}
	k.unreloaded = false
	return rerr
}

func (k *KeaReservations) reload() error {
	dial := k.Dial
	if dial == nil {
		dial = func(network, addr string) (net.Conn, error) {
			return net.DialTimeout(network, addr, 5*time.Second)
		}
	}
	conn, err := dial("unix", k.Socket)
	if err != nil {
		return err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	if err := json.NewEncoder(conn).Encode(map[string]string{"command": "config-reload"}); err != nil {
		return err
	}
	var answer struct {
		Result int    `json:"result"`
		Text   string `json:"text"`
	}
	if err := json.NewDecoder(conn).Decode(&answer); err != nil {
		return fmt.Errorf("read the answer: %w", err)
	}
	if answer.Result != 0 {
		return fmt.Errorf("result %d: %s", answer.Result, answer.Text)
	}
	return nil
}
