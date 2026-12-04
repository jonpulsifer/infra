package fleet

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/jonpulsifer/infra/apps/fleetd/netbox"
)

type NetBox struct {
	netbox.Client
}

func NewNetBox(url, token string, hc *http.Client) *NetBox {
	return &NetBox{netbox.Client{URL: url, Token: token, HTTP: hc}}
}

type Device = netbox.Device

type Attested = netbox.Attested

type Switch = netbox.Switch

const Role = netbox.Role

var liveStatuses = []string{"planned", "active", "failed", "decommissioning"}

func (n *NetBox) Devices(ctx context.Context, site string) ([]Device, error) {
	q := url.Values{}
	q.Set("site", site)
	q.Set("role", Role)
	for _, s := range liveStatuses {
		q.Add("status", s)
	}
	devices, err := n.Client.Devices(ctx, q)
	if err != nil {
		return nil, err
	}
	if err := n.WithInterfaces(ctx, devices); err != nil {
		return nil, err
	}
	sort.Slice(devices, func(a, b int) bool { return devices[a].Name < devices[b].Name })
	return devices, nil
}

func (n *NetBox) Find(ctx context.Context, site, filter, value string) ([]Device, error) {
	q := url.Values{}
	q.Set("site", site)
	q.Set("role", Role)
	q.Set(filter, value)
	return n.Client.Devices(ctx, q)
}

var ErrNoDevice = errors.New("NetBox has no such node")

func (n *NetBox) BySerial(ctx context.Context, site, serial string) (Device, error) {
	devices, err := n.Find(ctx, site, "serial", serial)
	if err != nil {
		return Device{}, err
	}
	for _, d := range devices {
		if strings.EqualFold(d.Serial, serial) {
			one := []Device{d}
			if err := n.WithInterfaces(ctx, one); err != nil {
				return Device{}, err
			}
			return one[0], nil
		}
	}
	return Device{}, ErrNoDevice
}

func (n *NetBox) ByID(ctx context.Context, site string, id int) (Device, error) {
	devices, err := n.Find(ctx, site, "id", fmt.Sprint(id))
	if err != nil {
		return Device{}, err
	}
	for _, d := range devices {
		if d.ID == id {
			return d, nil
		}
	}
	return Device{}, ErrNoDevice
}

func (n *NetBox) BySMBIOSUUID(ctx context.Context, site, uuid string) (Device, error) {
	devices, err := n.Find(ctx, site, "cf_smbios_uuid", uuid)
	if err != nil {
		return Device{}, err
	}
	for _, d := range devices {
		if d.SMBIOSUUID == strings.ToLower(uuid) {
			return d, nil
		}
	}
	return Device{}, ErrNoDevice
}

func (n *NetBox) Update(ctx context.Context, d Device, status string, fields map[string]any, kind, comment string) error {
	if err := n.Patch(ctx, d.ID, status, fields); err != nil {
		return err
	}
	if comment == "" {
		return nil
	}
	return n.Journal(ctx, d.ID, kind, comment)
}

func timestamp(t time.Time) string { return t.UTC().Format(time.RFC3339) }
