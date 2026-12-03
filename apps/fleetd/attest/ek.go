package attest

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/asn1"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/google/go-attestation/attest"

	"github.com/jonpulsifer/infra/apps/fleetd/netbox"
	"github.com/jonpulsifer/infra/apps/fleetd/protocol"
)

var oidSubjectAltName = asn1.ObjectIdentifier{2, 5, 29, 17}

type EKRoots struct {
	roots         *x509.CertPool
	intermediates *x509.CertPool
	Count         int
}

func LoadEKRoots(dir string) (*EKRoots, error) {
	paths, err := filepath.Glob(filepath.Join(dir, "*.pem"))
	if err != nil {
		return nil, err
	}
	r := &EKRoots{roots: x509.NewCertPool(), intermediates: x509.NewCertPool()}
	for _, p := range paths {
		b, err := os.ReadFile(p)
		if err != nil {
			return nil, err
		}
		for {
			var blk *pem.Block
			blk, b = pem.Decode(b)
			if blk == nil {
				break
			}
			c, err := x509.ParseCertificate(blk.Bytes)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", p, err)
			}
			r.Add(c)
		}
	}
	if r.Count == 0 {
		return nil, fmt.Errorf("no EK roots in %s", dir)
	}
	return r, nil
}

func (r *EKRoots) Add(c *x509.Certificate) {
	if bytes.Equal(c.RawSubject, c.RawIssuer) && c.CheckSignatureFrom(c) == nil {
		r.roots.AddCert(c)
	} else {
		r.intermediates.AddCert(c)
	}
	r.Count++
}

type VerifiedEK struct {
	Public crypto.PublicKey
	Alg    string
	Hash   string
	Issuer string
}

func EKHash(pub crypto.PublicKey) (string, error) {
	der, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(der)
	return hex.EncodeToString(sum[:]), nil
}

func ekAlg(pub crypto.PublicKey) (string, error) {
	switch k := pub.(type) {
	case *rsa.PublicKey:
		if k.N.BitLen() < 2048 {
			return "", fail(reasonEKWeak, "RSA EK of %d bits", k.N.BitLen())
		}
		if rocaVulnerable(k.N) {
			return "", fail(reasonEKROCA, "the RSA EK carries the ROCA fingerprint (CVE-2017-15361)")
		}
		return "rsa", nil
	case *ecdsa.PublicKey:
		if k.Curve != elliptic.P256() && k.Curve != elliptic.P384() {
			return "", fail(reasonEKWeak, "EK curve %s", k.Curve.Params().Name)
		}
		return "ecc", nil
	default:
		return "", fail(reasonEKWeak, "EK key type %T", pub)
	}
}

func (r *EKRoots) Verify(ek protocol.EK, now time.Time) (VerifiedEK, error) {
	if len(ek.Public) == 0 {
		return VerifiedEK{}, fail(reasonEKMissing, "an EK has no public key")
	}
	pub, err := x509.ParsePKIXPublicKey(ek.Public)
	if err != nil {
		return VerifiedEK{}, fail(reasonEKMissing, "EK public key: %v", err)
	}
	v := VerifiedEK{Public: pub}
	if v.Alg, err = ekAlg(pub); err != nil {
		return VerifiedEK{}, err
	}
	if v.Hash, err = EKHash(pub); err != nil {
		return VerifiedEK{}, fail(reasonEKMissing, "EK hash: %v", err)
	}
	if len(ek.Cert) == 0 {
		return v, nil
	}
	cert, err := attest.ParseEKCertificate(ek.Cert)
	if err != nil {
		return VerifiedEK{}, fail(reasonEKChain, "EK certificate: %v", err)
	}
	der, err := x509.MarshalPKIXPublicKey(cert.PublicKey)
	if err != nil || !bytes.Equal(der, ek.Public) {
		return VerifiedEK{}, fail(reasonEKMismatch, "the EK certificate names another key")
	}
	unhandled := cert.UnhandledCriticalExtensions[:0]
	for _, oid := range cert.UnhandledCriticalExtensions {
		if !oid.Equal(oidSubjectAltName) {
			unhandled = append(unhandled, oid)
		}
	}
	cert.UnhandledCriticalExtensions = unhandled
	if _, err := cert.Verify(x509.VerifyOptions{
		Roots:         r.roots,
		Intermediates: r.intermediates,
		CurrentTime:   now,
		KeyUsages:     []x509.ExtKeyUsage{x509.ExtKeyUsageAny},
	}); err != nil {
		return VerifiedEK{}, fail(reasonEKChain, "EK certificate from %q: %v", cert.Issuer.CommonName, err)
	}
	v.Issuer = cert.Issuer.CommonName
	return v, nil
}

type Failure struct {
	Reason          string
	Detail          string
	Unauthenticated bool
	Unquarantined   bool
}

func (f *Failure) Error() string { return f.Reason + ": " + f.Detail }

func fail(reason, format string, args ...any) error {
	return &Failure{Reason: reason, Detail: fmt.Sprintf(format, args...)}
}

func reasonOf(err error) string {
	var f *Failure
	if errors.As(err, &f) {
		return f.Reason
	}
	return reasonInternal
}

const (
	reasonUnknownMachine = "unknown-machine"
	reasonMACMismatch    = "mac-mismatch"
	reasonMACInvalid     = "invalid-mac"
	reasonEKMissing      = "ek-missing"
	reasonEKWeak         = "ek-weak"
	reasonEKROCA         = "ek-roca"
	reasonEKChain        = "ek-chain"
	reasonEKMismatch     = "ek-mismatch"
	reasonEKUnpinned     = "ek-unpinned"
	reasonEKHash         = "ek-hash-mismatch"
	reasonEKPending      = "ek-pending-approval"
	reasonBinding        = "ek-binding-changed"
	reasonBindingAuthor  = "ek-binding-unauthored"
	reasonBindingRemoved = "ek-binding-removed"
	reasonAK             = "ak-invalid"
	reasonSession        = "session"
	reasonConfirm        = "confirm-signature"
	reasonActivation     = "activation"
	reasonQuote          = "quote"
	reasonEventLog       = "event-log"
	reasonPolicy         = "policy"
	reasonLDevID         = "ldevid"
	reasonStatus         = "status"
	reasonDevID          = "devid-on-file"
	reasonUnattended     = "unattended-boot"
	reasonNetBox         = "netbox-unavailable"
	reasonSerial         = "invalid-serial"
	reasonField          = "invalid-field"
	reasonInternal       = "internal"
)

func normalMAC(m string) string { return netbox.NormalMAC(m) }
