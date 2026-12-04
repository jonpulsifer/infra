package fleetboot

import (
	"bufio"
	"bytes"
	"strings"
)

func mountpointIn(mountinfo []byte, path string) bool {
	s := bufio.NewScanner(bytes.NewReader(mountinfo))
	for s.Scan() {
		f := strings.Fields(s.Text())
		if len(f) >= 5 && strings.ReplaceAll(f[4], `\040`, " ") == path {
			return true
		}
	}
	return false
}
