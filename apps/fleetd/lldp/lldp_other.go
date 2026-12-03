//go:build !linux

package lldp

import (
	"errors"
	"time"

	"github.com/jonpulsifer/infra/apps/fleetd/protocol"
)

func Listen(string, time.Duration) (protocol.LLDP, error) {
	return protocol.LLDP{}, errors.New("an AF_PACKET socket needs Linux")
}
