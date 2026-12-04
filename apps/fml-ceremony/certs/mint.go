package certs

import (
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"math/big"
	"time"
)

var NoExpiry = time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC)

const serialSalt = "fml-cert-serial-v1"

const SerialOctets = 16

type Profile struct {
	Path       string
	RawSubject []byte
	MaxPathLen int
	NotBefore  time.Time
	NotAfter   time.Time
}

func Serial(pub ed25519.PublicKey, path string) (*big.Int, error) {
	okm, err := hkdf.Key(sha256.New, pub, []byte(serialSalt), path, SerialOctets)
	if err != nil {
		return nil, err
	}
	sn := new(big.Int).SetBytes(okm)
	if sn.Sign() <= 0 {
		return nil, fmt.Errorf("certs: derived serial for %q is not positive", path)
	}
	return sn, nil
}

const _ = uint(19 - SerialOctets)

func subjectKeyID(pub ed25519.PublicKey) []byte {
	sum := sha1.Sum(pub)
	return sum[:]
}

func template(p Profile, pub ed25519.PublicKey) (*x509.Certificate, error) {
	if len(p.RawSubject) == 0 {
		return nil, errors.New("certs: no subject")
	}
	if p.NotBefore.IsZero() || p.NotAfter.IsZero() {
		return nil, errors.New("certs: notBefore and notAfter must be pinned, not taken from the clock")
	}
	if !p.NotBefore.Before(p.NotAfter) {
		return nil, fmt.Errorf("certs: notBefore %s is not before notAfter %s", p.NotBefore, p.NotAfter)
	}
	sn, err := Serial(pub, p.Path)
	if err != nil {
		return nil, err
	}
	return &x509.Certificate{
		SerialNumber: sn,
		RawSubject:   p.RawSubject,
		SubjectKeyId: subjectKeyID(pub),
		NotBefore:    p.NotBefore.UTC(),
		NotAfter:     p.NotAfter.UTC(),
		KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign |
			x509.KeyUsageDigitalSignature,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLen:            p.MaxPathLen,
		MaxPathLenZero:        p.MaxPathLen == 0,
	}, nil
}

type nilReader struct{}

func (nilReader) Read([]byte) (int, error) {
	return 0, errors.New("certs: certificate creation asked for randomness, which would make it unreproducible")
}

var _ io.Reader = nilReader{}

func SelfSigned(key ed25519.PrivateKey, p Profile) ([]byte, error) {
	pub, ok := key.Public().(ed25519.PublicKey)
	if !ok {
		return nil, fmt.Errorf("certs: signing key is %T, want ed25519", key.Public())
	}
	tmpl, err := template(p, pub)
	if err != nil {
		return nil, err
	}
	return x509.CreateCertificate(nilReader{}, tmpl, tmpl, pub, key)
}

func SignedBy(key ed25519.PrivateKey, p Profile, parent *x509.Certificate, parentKey ed25519.PrivateKey) ([]byte, error) {
	pub, ok := key.Public().(ed25519.PublicKey)
	if !ok {
		return nil, fmt.Errorf("certs: signing key is %T, want ed25519", key.Public())
	}
	tmpl, err := template(p, pub)
	if err != nil {
		return nil, err
	}
	return x509.CreateCertificate(nilReader{}, tmpl, parent, pub, parentKey)
}
