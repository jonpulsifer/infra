package main

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/pem"
	"testing"
)

func TestProbe(t *testing.T) {
	ca, key, trust := root()
	_, _, seed := root()
	for n := int64(1); n <= 2; n++ {
		_, k, _ := ed25519.GenerateKey(nil)
		csr, e := x509.CreateCertificateRequest(nil, &x509.CertificateRequest{}, k)
		if e != nil {
			t.Fatal(e)
		}
		status := issue(csr, n, ca, key)
		der, _ := x509.MarshalPKCS8PrivateKey(k)
		bundle := append(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), status["certificateChain"].(string)...)
		leaf, ok := verify(bundle, []byte(trust))
		if !ok || leaf.SerialNumber.Int64() != n {
			t.Fail()
		}
		if _, ok := verify(bundle, []byte(seed)); ok {
			t.Fail()
		}
	}
}
