package bmc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/bmc-toolbox/bmclib/v2/providers/intelamt"
)

const (
	On  = "on"
	Off = "off"
)

type BMC interface {
	Power(ctx context.Context) (string, error)
	PowerOff(ctx context.Context) error
	PowerOn(ctx context.Context) error
	PXEOnce(ctx context.Context) error
}

type Credential struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func LoadCredential(path string) (Credential, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return Credential{}, err
	}
	var c Credential
	if err := json.Unmarshal(b, &c); err != nil {
		return Credential{}, fmt.Errorf("%s is not a JSON object with username and password", path)
	}
	if c.Username == "" || c.Password == "" {
		return Credential{}, fmt.Errorf("%s needs both username and password", path)
	}
	return c, nil
}

type Dialer struct {
	Credentials map[string]Credential
	AMTPort     int
	Timeout     time.Duration

	mu   sync.Mutex
	open map[string]BMC
}

func (d *Dialer) Dial(bmcType, host string) (BMC, error) {
	if host == "" {
		return nil, errors.New("the BMC has no address")
	}
	cred, ok := d.Credentials[bmcType]
	if !ok {
		return nil, fmt.Errorf("no credential is configured for bmc_type %q", bmcType)
	}
	key := bmcType + "/" + host
	d.mu.Lock()
	defer d.mu.Unlock()
	if b, ok := d.open[key]; ok {
		return b, nil
	}
	var b BMC
	switch bmcType {
	case "amt":
		b = NewAMT(host, d.AMTPort, cred, d.Timeout)
	default:
		return nil, fmt.Errorf("bmc_type %q has no native driver", bmcType)
	}
	if d.open == nil {
		d.open = map[string]BMC{}
	}
	d.open[key] = b
	return b, nil
}

type AMT struct {
	conn    *intelamt.Conn
	timeout time.Duration
	mu      sync.Mutex
}

func NewAMT(host string, port int, cred Credential, timeout time.Duration) *AMT {
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	return &AMT{
		conn:    intelamt.New(host, cred.Username, cred.Password, intelamt.WithHostScheme("http"), intelamt.WithPort(uint32(port))),
		timeout: timeout,
	}
}

func (a *AMT) do(ctx context.Context, f func(context.Context) error) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, a.timeout)
	defer cancel()
	if err := a.conn.Open(ctx); err != nil {
		return oneLine(err)
	}
	defer a.conn.Close(ctx)
	return oneLine(f(ctx))
}

func (a *AMT) Power(ctx context.Context) (string, error) {
	var state string
	err := a.do(ctx, func(ctx context.Context) error {
		var err error
		state, err = a.conn.PowerStateGet(ctx)
		return err
	})
	return state, err
}

func (a *AMT) PowerOff(ctx context.Context) error { return a.set(ctx, Off) }

func (a *AMT) PowerOn(ctx context.Context) error { return a.set(ctx, On) }

func (a *AMT) set(ctx context.Context, state string) error {
	return a.do(ctx, func(ctx context.Context) error {
		if _, err := a.conn.PowerStateGet(ctx); err != nil {
			return fmt.Errorf("read the power state: %w", err)
		}
		_, err := a.conn.PowerSet(ctx, state)
		return err
	})
}

func (a *AMT) PXEOnce(ctx context.Context) error {
	return a.do(ctx, func(ctx context.Context) error {
		_, err := a.conn.BootDeviceSet(ctx, "pxe", false, true)
		return err
	})
}

func oneLine(err error) error {
	if err == nil {
		return nil
	}
	return lineError{err}
}

type lineError struct{ err error }

func (e lineError) Error() string { return strings.Join(strings.Fields(e.err.Error()), " ") }

func (e lineError) Unwrap() error { return e.err }
