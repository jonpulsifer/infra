package attest

import (
	"context"
	"crypto/x509"
)

type BootSession struct {
	ID      string
	Machine string
	AK      []byte
	Nonce   []byte
}

func (v *Verifier) handOver(ctx context.Context, id string, s *session) {
	if v.Booted == nil || s.ak == nil {
		return
	}
	der, err := x509.MarshalPKIXPublicKey(s.ak.Public)
	if err != nil {
		v.Log.Error("boot session: the AK does not marshal", "machine", s.machine.Name, "err", err)
		return
	}
	v.Booted(ctx, BootSession{ID: id, Machine: s.machine.Name, AK: der, Nonce: append([]byte{}, s.nonce...)})
}
