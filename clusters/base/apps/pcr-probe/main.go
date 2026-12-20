package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"os"
	"strings"
	"time"
)

const signer = "probe.kthx.dev/pcr-6f83"
const api = "/apis/certificates.k8s.io/v1beta1/"
const requests = api + "namespaces/pcr-probe/podcertificaterequests"
const sa = "/var/run/secrets/kubernetes.io/serviceaccount/"
const identity = "consumer.pcr-probe.invalid"

type object = map[string]any

func check(ok bool) {
	if !ok {
		fmt.Println("probe check failed")
		os.Exit(1)
	}
}
func read(path string) []byte { b, e := os.ReadFile(path); check(e == nil); return b }
func call(client *http.Client, path string, patch object, out any) {
	method := "GET"
	var data []byte
	if patch != nil {
		method = "PATCH"
		var err error
		data, err = json.Marshal(patch)
		check(err == nil)
	}
	host := net.JoinHostPort(os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT_HTTPS"))
	req, e := http.NewRequest(method, "https://"+host+path, bytes.NewReader(data))
	check(e == nil)
	req.Header.Set("Authorization", "Bearer "+string(read(sa+"token")))
	if patch != nil {
		req.Header.Set("Content-Type", "application/merge-patch+json")
	}
	res, e := client.Do(req)
	check(e == nil)
	defer res.Body.Close()
	if res.StatusCode != 200 {
		fmt.Println(method, res.StatusCode)
		check(false)
	}
	if out != nil {
		check(json.NewDecoder(res.Body).Decode(out) == nil)
	}
}
func cert(template, parent *x509.Certificate, pub ed25519.PublicKey, key ed25519.PrivateKey) string {
	der, e := x509.CreateCertificate(nil, template, parent, pub, key)
	check(e == nil)
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}
func root() (*x509.Certificate, ed25519.PrivateKey, string) {
	pub, key, e := ed25519.GenerateKey(nil)
	check(e == nil)
	now := time.Now().UTC().Truncate(time.Second)
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Disposable PCR probe"}, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(2 * time.Hour), IsCA: true, BasicConstraintsValid: true, MaxPathLenZero: true, KeyUsage: x509.KeyUsageCertSign}
	return ca, key, cert(ca, ca, pub, key)
}
func issue(csr []byte, n int64, ca *x509.Certificate, key ed25519.PrivateKey) object {
	r, e := x509.ParseCertificateRequest(csr)
	check(e == nil && r.CheckSignature() == nil)
	pub, ok := r.PublicKey.(ed25519.PublicKey)
	check(ok)
	now := time.Now().UTC().Truncate(time.Second)
	leaf := &x509.Certificate{SerialNumber: big.NewInt(n), DNSNames: []string{identity}, NotBefore: now, NotAfter: now.Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	return object{"certificateChain": cert(leaf, ca, pub, key), "notBefore": now, "notAfter": leaf.NotAfter, "beginRefreshAt": now.Add(11 * time.Minute), "conditions": []object{{"type": "Issued", "status": "True", "reason": "ProbeIssued", "message": "Disposable test only", "lastTransitionTime": now}}}
}

type request struct {
	Metadata struct{ Name, ResourceVersion string }
	Spec     struct {
		SignerName, ServiceAccountName, PodName, PodUID string
		MaxExpirationSeconds                            int
		StubPKCS10Request                               []byte
	}
	Status struct{ Conditions []object }
}

func sign() {
	roots := x509.NewCertPool()
	check(roots.AppendCertsFromPEM(read(sa + "ca.crt")))
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	ca, key, bundle := root()
	call(client, api+"clustertrustbundles/pcr-probe-6f83", object{"spec": object{"trustBundle": bundle}}, nil)
	var uid string
	var count int64
	for count < 2 {
		var list struct{ Items []request }
		call(client, requests, nil, &list)
		for _, r := range list.Items {
			s := r.Spec
			if s.SignerName != signer || s.ServiceAccountName != "consumer" || !strings.HasPrefix(s.PodName, "consumer-") || s.MaxExpirationSeconds != 3600 || len(r.Status.Conditions) != 0 {
				continue
			}
			check(s.PodUID != "" && (uid == "" || uid == s.PodUID))
			uid = s.PodUID
			count++
			status := issue(s.StubPKCS10Request, count, ca, key)
			call(client, requests+"/"+r.Metadata.Name+"/status", object{"metadata": object{"resourceVersion": r.Metadata.ResourceVersion}, "status": status}, nil)
			fmt.Println("issued", count, status["notBefore"], "refresh", status["beginRefreshAt"])
			break
		}
		time.Sleep(5 * time.Second)
	}
}
func verify(bundle, trust []byte) (*x509.Certificate, bool) {
	pair, e := tls.X509KeyPair(bundle, bundle)
	check(e == nil && len(pair.Certificate) == 1)
	leaf, e := x509.ParseCertificate(pair.Certificate[0])
	check(e == nil && leaf.NotAfter.Sub(leaf.NotBefore) == time.Hour)
	roots := x509.NewCertPool()
	check(roots.AppendCertsFromPEM(trust))
	_, e = leaf.Verify(x509.VerifyOptions{Roots: roots, DNSName: identity})
	return leaf, e == nil
}
func main() {
	if os.Args[1] == "sign" {
		sign()
		return
	}
	var first *x509.Certificate
	for {
		leaf, ok := verify(read("/projection/credential"), read("/projection/trust"))
		if ok && (first == nil || !first.Equal(leaf)) {
			fmt.Printf("verified key and chain serial=%s start=%s end=%s fingerprint=%x\n", leaf.SerialNumber, leaf.NotBefore, leaf.NotAfter, sha256.Sum256(leaf.Raw))
			if first != nil {
				check(leaf.SerialNumber.Int64() == 2 && leaf.NotBefore.Sub(first.NotBefore) >= 10*time.Minute && leaf.NotBefore.Before(first.NotAfter) && !bytes.Equal(first.RawSubjectPublicKeyInfo, leaf.RawSubjectPublicKeyInfo))
				fmt.Println("PASS renewed with new key")
				return
			}
			check(leaf.SerialNumber.Int64() == 1)
			first = leaf
		}
		time.Sleep(5 * time.Second)
	}
}
