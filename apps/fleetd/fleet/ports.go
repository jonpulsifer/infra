package fleet

import (
	"context"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var portName = regexp.MustCompile(`^(?i:port) ?([1-9][0-9]{0,3})$`)

func portNumber(portID string) (int, bool) {
	m := portName.FindStringSubmatch(strings.TrimSpace(portID))
	if m == nil {
		return 0, false
	}
	n, _ := strconv.Atoi(m[1])
	return n, true
}

func (r *Reconciler) checkPort(ctx context.Context, d Device) error {
	now := r.Now()
	if d.ExpectedPort == 0 || (!d.Installing() && d.Status != "active") || !fresh(d.Attested.At, now, AttestedPortTTL) {
		return nil
	}
	port, _ := r.where(ctx, d, now.Add(-AttestedPortTTL))
	if port == 0 || port == d.ExpectedPort {
		return nil
	}
	why := "fleetd: its intake pass attested the node " + portMismatch(port, d.ExpectedPort, "its expected_port")
	return r.journalOnce(ctx, fmt.Sprintf("port-moved/%d/%d", d.ID, port), d, "warning", why)
}
