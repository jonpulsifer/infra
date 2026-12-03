package lldp

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jonpulsifer/infra/apps/fleetd/protocol"
)

const (
	etherTypeLLDP   = 0x88cc
	Wait            = 35 * time.Second
	maxText         = 255
	packetMulticast = 2
)

var group = [6]byte{0x01, 0x80, 0xc2, 0x00, 0x00, 0x0e}

var errNotLLDP = errors.New("not an LLDP frame")

func fromSwitch(frame []byte, pkttype uint8) bool {
	return pkttype == packetMulticast && len(frame) >= 6 && [6]byte(frame[:6]) == group
}

func Parse(frame []byte) (protocol.LLDP, error) {
	off := 12
	for {
		if len(frame) < off+2 {
			return protocol.LLDP{}, errNotLLDP
		}
		switch binary.BigEndian.Uint16(frame[off:]) {
		case 0x8100, 0x88a8:
			off += 4
			continue
		case etherTypeLLDP:
			return parseLLDPDU(frame[off+2:])
		}
		return protocol.LLDP{}, errNotLLDP
	}
}

func parseLLDPDU(b []byte) (protocol.LLDP, error) {
	var l protocol.LLDP
	for len(b) >= 2 {
		header := binary.BigEndian.Uint16(b)
		typ, n := header>>9, int(header&0x1ff)
		b = b[2:]
		if n > len(b) {
			return protocol.LLDP{}, fmt.Errorf("TLV %d is %d bytes, %d remain", typ, n, len(b))
		}
		v := b[:n]
		b = b[n:]
		switch typ {
		case 0:
			b = nil
		case 1:
			if n < 2 {
				return protocol.LLDP{}, errors.New("an empty chassis ID")
			}
			l.ChassisID = id(v[0], v[1:], 4, 5)
		case 2:
			if n < 2 {
				return protocol.LLDP{}, errors.New("an empty port ID")
			}
			l.PortID = id(v[0], v[1:], 3, 4)
		case 4:
			l.PortDescription = text(v)
		case 5:
			l.SystemName = text(v)
		}
	}
	if l.ChassisID == "" || l.PortID == "" {
		return protocol.LLDP{}, errors.New("no chassis ID or port ID")
	}
	return l, nil
}

func id(subtype byte, v []byte, macSubtype, addrSubtype byte) string {
	switch {
	case subtype == macSubtype && len(v) == 6:
		return net.HardwareAddr(v).String()
	case subtype == addrSubtype && len(v) > 1:
		if a, ok := netip.AddrFromSlice(v[1:]); ok && (v[0] == 1 && a.Is4() || v[0] == 2 && a.Is6()) {
			return a.String()
		}
	}
	return text(v)
}

func text(v []byte) string {
	if len(v) > maxText {
		v = v[:maxText]
	}
	out := make([]byte, len(v))
	for i, c := range v {
		if c < 0x20 || c > 0x7e {
			c = '?'
		}
		out[i] = c
	}
	return strings.TrimSpace(string(out))
}

func Interface(sys, mac string) string {
	if mac == "" {
		return ""
	}
	entries, _ := os.ReadDir(filepath.Join(sys, "class/net"))
	other := ""
	for _, e := range entries {
		dir := filepath.Join(sys, "class/net", e.Name())
		b, err := os.ReadFile(filepath.Join(dir, "address"))
		if err != nil || !strings.EqualFold(strings.TrimSpace(string(b)), mac) {
			continue
		}
		if _, err := os.Stat(filepath.Join(dir, "device")); err == nil {
			return e.Name()
		}
		if other == "" {
			other = e.Name()
		}
	}
	return other
}

func Address(ifname string) string {
	iface, err := net.InterfaceByName(ifname)
	if err != nil {
		return ""
	}
	addrs, err := iface.Addrs()
	if err != nil {
		return ""
	}
	for _, a := range addrs {
		p, err := netip.ParsePrefix(a.String())
		if err == nil && p.Addr().Is4() && p.Addr().IsGlobalUnicast() {
			return p.Addr().String()
		}
	}
	return ""
}
