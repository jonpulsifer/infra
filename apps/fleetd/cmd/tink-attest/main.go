package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/google/go-tpm/legacy/tpm2"

	"github.com/jonpulsifer/infra/apps/fleetd/client"
	"github.com/jonpulsifer/infra/apps/fleetd/protocol"
)

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func logf(format string, args ...any) {
	line := "attest: " + fmt.Sprintf(format, args...) + "\n"
	os.Stdout.WriteString(line)
	for _, tty := range []string{"/dev/tty0", "/dev/ttyS0"} {
		if f, err := os.OpenFile(tty, os.O_WRONLY, 0); err == nil {
			f.WriteString(line)
			f.Close()
		}
	}
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "inspect" {
		if err := inspect(os.Args[2:], os.Stdout); err != nil {
			fmt.Fprintf(os.Stderr, "inspect: %v\n", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "renew" {
		if err := renew(os.Args[2:]); err != nil {
			printf("RENEWAL FAILED: %v", err)
			os.Exit(1)
		}
		return
	}
	url := flag.String("url", env("ATTEST_URL", ""), "fleetd device flow base URL, such as https://enroll.lolwtf.ca/attest")
	device := flag.String("tpm", env("TPM_DEVICE", "/dev/tpmrm0"), "TPM resource manager device")
	eventLog := flag.String("event-log", env("EVENT_LOG", "/sys/kernel/security/tpm0/binary_bios_measurements"), "TCG event log")
	mac := flag.String("mac", env("MAC", ""), "MAC of the NIC the machine booted from")
	serial := flag.String("serial", env("SERIAL", client.ReadTrim("/sys/class/dmi/id/product_serial")), "SMBIOS serial")
	uuid := flag.String("uuid", env("UUID", client.ReadTrim("/sys/class/dmi/id/product_uuid")), "SMBIOS UUID")
	storeNV := flag.Bool("store-nv", env("STORE_NV", "true") == "true", "store the certificates in TPM NV")
	installCode := flag.String("install-code", env("INSTALL_CODE_FILE", "/tmp/fleet/install_code"), "where to write the install code the service answers")
	timeout := flag.Duration("timeout", 10*time.Minute, "give up after this long")
	flag.Parse()

	m := client.LocalMachine(*serial, *uuid, *mac)
	if err := run(*url, *device, *eventLog, m, *storeNV, *installCode, *timeout, client.Network(m.MAC, logf)); err != nil {
		logf("FAILED: %v", err)
		os.Exit(exitCode(err))
	}
}

const exitRefused = 3

func exitCode(err error) int {
	var refused *client.RefusedError
	if errors.As(err, &refused) && (refused.Status == http.StatusBadRequest || refused.Status == http.StatusForbidden) {
		return exitRefused
	}
	return 1
}

func run(url, device, eventLog string, m protocol.Machine, storeNV bool, installCode string, timeout time.Duration, net func() *protocol.Network) error {
	if url == "" {
		return errors.New("ATTEST_URL is required")
	}
	if m.Serial == "" {
		return errors.New("no SMBIOS serial; run as root or set SERIAL")
	}
	log, err := os.ReadFile(eventLog)
	if err != nil {
		return fmt.Errorf("event log: %w", err)
	}
	rw, err := tpm2.OpenTPM(device)
	if err != nil {
		return fmt.Errorf("open %s: %w", device, err)
	}
	defer rw.Close()

	logf("attesting serial %s mac %s against %s", m.Serial, m.MAC, url)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	res, err := client.Run(ctx, rw, client.Config{
		BaseURL:  url,
		HTTP:     &http.Client{Timeout: 2 * time.Minute},
		Machine:  m,
		EventLog: log,
		StoreNV:  storeNV,
		Logf:     logf,
		Network:  net,
	})
	if err != nil {
		return err
	}
	logf("PASSED: LDevID and LAK issued; NV %x", res.NVIndexes)
	if res.InstallCode == "" {
		logf("no install code in the answer")
		return removeInstallCode(installCode)
	}
	if err := writeInstallCode(installCode, res.InstallCode); err != nil {
		return fmt.Errorf("write the install code: %w", err)
	}
	logf("install code written to %s", installCode)
	return nil
}

func writeInstallCode(path, code string) error {
	dir := filepath.Dir(path)
	if _, err := os.Stat(dir); errors.Is(err, fs.ErrNotExist) {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
		if err := os.Chmod(dir, 0o700); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".install_code-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err := f.WriteString(code); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func removeInstallCode(path string) error {
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("remove the stale install code: %w", err)
	}
	return nil
}
