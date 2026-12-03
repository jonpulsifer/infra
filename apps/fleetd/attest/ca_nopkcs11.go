//go:build !cgo

package attest

import (
	"errors"
	"os"
	"time"
)

func pkcs11Configured() bool { return os.Getenv("ATTEST_CA_PKCS11_MODULE") != "" }

func loadPKCS11CA(string, time.Duration) (*CA, error) {
	return nil, errors.New("ATTEST_CA_PKCS11_MODULE is set, but this fleetd was built without cgo")
}
