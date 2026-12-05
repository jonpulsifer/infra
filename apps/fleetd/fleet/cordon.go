package fleet

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

const QuarantinedVerdict = "quarantined"

type Cluster struct {
	Server string
	Token  string
	Client *http.Client
	Ledger *JoinLedger
}

func NewCluster(server, caFile, tokenFile string) (*Cluster, error) {
	ca, err := os.ReadFile(caFile)
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(ca) {
		return nil, fmt.Errorf("%s holds no certificate", caFile)
	}
	token, err := ReadSecret(tokenFile)
	if err != nil {
		return nil, err
	}
	if token == "" {
		return nil, fmt.Errorf("%s is empty", tokenFile)
	}
	return &Cluster{
		Server: strings.TrimSuffix(server, "/"),
		Token:  token,
		Client: &http.Client{
			Timeout:   15 * time.Second,
			Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS13}},
		},
		Ledger: &JoinLedger{},
	}, nil
}

func (c *Cluster) Cordon(ctx context.Context, node string) error {
	return c.do(ctx, http.MethodPatch, "/api/v1/nodes/"+url.PathEscape(node), "application/merge-patch+json", json.RawMessage(`{"spec":{"unschedulable":true}}`), nil)
}

var errEvictionBlocked = errors.New("429 Too Many Requests")

func (c *Cluster) do(ctx context.Context, method, path, contentType string, body, out any) error {
	var payload io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		payload = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.Server+path, payload)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := c.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		status := errors.New(resp.Status)
		switch resp.StatusCode {
		case http.StatusNotFound:
			return ErrNotFound
		case http.StatusConflict:
			status = ErrConflict
		case http.StatusTooManyRequests:
			status = errEvictionBlocked
		}
		return fmt.Errorf("%s %s: %w: %s", method, path, status, strings.TrimSpace(string(msg)))
	}
	if out != nil {
		return json.NewDecoder(resp.Body).Decode(out)
	}
	return nil
}

func (r *Reconciler) cordonQuarantined(ctx context.Context, d Device) error {
	if !strings.HasPrefix(d.Verdict, QuarantinedVerdict) || r.Config.IsControlPlane(d.Class) {
		return nil
	}
	if r.Cluster == nil {
		return r.journalOnce(ctx, "cordon-off/"+d.Name, d, "warning", "fleetd: the node is quarantined, and fleetd has no credentials for the cluster's API; cordon it by hand")
	}
	err := r.Cluster.Cordon(ctx, d.Name)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("cordon: %w", err)
	}
	key := "cordoned/" + d.Name + "/" + d.Verdict
	r.mu.Lock()
	seen := r.reported[key]
	r.mu.Unlock()
	if !seen {
		Audit("fleet.cordon", r.Config.Site, d, "", d.Verdict)
	}
	return r.journalOnce(ctx, key, d, "danger", fmt.Sprintf("fleetd: cordoned the node; its attest_verdict is %q. Clear the verdict, then uncordon it", d.Verdict))
}
