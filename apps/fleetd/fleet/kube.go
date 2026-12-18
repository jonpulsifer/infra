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

const FieldManager = "fleet-controller"

const ManagedLabel = "lolwtf.ca/managed-by"

type Kube struct {
	Server    string
	Namespace string
	Client    *http.Client
	Workflows WorkflowStore
}

type Resource struct {
	Group, Version, Plural, Kind string
}

var (
	HardwareResource = Resource{"tinkerbell.org", "v1alpha1", "hardware", "Hardware"}
	WorkflowResource = Resource{"tinkerbell.org", "v1alpha1", "workflows", "Workflow"}
	MachineResource  = Resource{"bmc.tinkerbell.org", "v1alpha1", "machines", "Machine"}
	JobResource      = Resource{"bmc.tinkerbell.org", "v1alpha1", "jobs", "Job"}
	TaskResource     = Resource{"bmc.tinkerbell.org", "v1alpha1", "tasks", "Task"}
)

func (r Resource) apiVersion() string { return r.Group + "/" + r.Version }

var ErrNotFound = errors.New("not found")

var ErrConflict = errors.New("409 Conflict")

func NewKube(server, caFile, certFile, keyFile, namespace string) (*Kube, error) {
	ca, err := os.ReadFile(caFile)
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(ca) {
		return nil, fmt.Errorf("%s holds no certificate", caFile)
	}
	cert, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, err
	}
	return &Kube{
		Server:    strings.TrimSuffix(server, "/"),
		Namespace: namespace,
		Client: &http.Client{
			Timeout: 30 * time.Second,
			Transport: &http.Transport{TLSClientConfig: &tls.Config{
				RootCAs:      pool,
				Certificates: []tls.Certificate{cert},
				MinVersion:   tls.VersionTLS13,
			}},
		},
	}, nil
}

func (k *Kube) workflows(r Resource) WorkflowStore {
	if k.Workflows != nil && r == WorkflowResource {
		return k.Workflows
	}
	return nil
}

func (k *Kube) path(r Resource, name string) string {
	p := fmt.Sprintf("/apis/%s/%s/namespaces/%s/%s", r.Group, r.Version, k.Namespace, r.Plural)
	if name != "" {
		p += "/" + name
	}
	return p
}

func (k *Kube) do(ctx context.Context, method, path, contentType string, body []byte, out any) error {
	if k.Client == nil {
		return fmt.Errorf("%s %s: Tinkerbell API is not configured", method, path)
	}
	req, err := http.NewRequestWithContext(ctx, method, k.Server+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := k.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return ErrNotFound
	}
	if resp.StatusCode/100 != 2 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		status := errors.New(resp.Status)
		if resp.StatusCode == http.StatusConflict {
			status = ErrConflict
		}
		return fmt.Errorf("%s %s: %w: %s", method, path, status, strings.TrimSpace(string(msg)))
	}
	if out != nil {
		return json.NewDecoder(resp.Body).Decode(out)
	}
	return nil
}

type Object map[string]any

func (o Object) metadata() map[string]any {
	m, _ := o["metadata"].(map[string]any)
	return m
}

func (o Object) Name() string {
	s, _ := o.metadata()["name"].(string)
	return s
}

func (o Object) Created() time.Time {
	s, _ := o.metadata()["creationTimestamp"].(string)
	t, _ := time.Parse(time.RFC3339, s)
	return t
}

func (o Object) ResourceVersion() string {
	s, _ := o.metadata()["resourceVersion"].(string)
	return s
}

func (o Object) Labels() map[string]string {
	out := map[string]string{}
	l, _ := o.metadata()["labels"].(map[string]any)
	for k, v := range l {
		if s, ok := v.(string); ok {
			out[k] = s
		}
	}
	return out
}

func (o Object) Annotations() map[string]string {
	out := map[string]string{}
	a, _ := o.metadata()["annotations"].(map[string]any)
	for k, v := range a {
		if s, ok := v.(string); ok {
			out[k] = s
		}
	}
	return out
}

func (o Object) State() string {
	st, _ := o["status"].(map[string]any)
	s, _ := st["state"].(string)
	return s
}

func (o Object) GlobalExecutionStop() (time.Time, bool) {
	st, _ := o["status"].(map[string]any)
	s, _ := st["globalExecutionStop"].(string)
	t, err := time.Parse(time.RFC3339, s)
	return t, err == nil && !t.IsZero()
}

func (o Object) GlobalTimeout() (time.Duration, bool) {
	st, _ := o["status"].(map[string]any)
	s, _ := st["globalTimeout"].(float64)
	return time.Duration(s) * time.Second, s > 0
}

func (o Object) CurrentAction() string {
	st, _ := o["status"].(map[string]any)
	cs, _ := st["currentState"].(map[string]any)
	s, _ := cs["actionName"].(string)
	return s
}

func (o Object) FailedAction() (name, state, message string) {
	st, _ := o["status"].(map[string]any)
	tasks, _ := st["tasks"].([]any)
	for _, t := range tasks {
		task, _ := t.(map[string]any)
		actions, _ := task["actions"].([]any)
		for _, a := range actions {
			act, _ := a.(map[string]any)
			s, _ := act["state"].(string)
			s = strings.TrimPrefix(s, "STATE_")
			if s == "FAILED" || s == "TIMEOUT" {
				name, _ := act["name"].(string)
				message, _ := act["message"].(string)
				return name, s, message
			}
		}
	}
	return "", "", ""
}

func (o Object) Condition(kind string) (status, message string, at time.Time, ok bool) {
	st, _ := o["status"].(map[string]any)
	conds, _ := st["conditions"].([]any)
	for _, c := range conds {
		cond, _ := c.(map[string]any)
		if t, _ := cond["type"].(string); t != kind {
			continue
		}
		status, _ = cond["status"].(string)
		message, _ = cond["message"].(string)
		s, _ := cond["time"].(string)
		at, _ = time.Parse(time.RFC3339, s)
		return status, message, at, true
	}
	return "", "", time.Time{}, false
}

func (k *Kube) Annotate(ctx context.Context, r Resource, name string, annotations map[string]string) error {
	if w := k.workflows(r); w != nil {
		return w.Annotate(ctx, name, annotations)
	}
	body, err := json.Marshal(map[string]any{"metadata": map[string]any{"annotations": annotations}})
	if err != nil {
		return err
	}
	q := url.Values{"fieldManager": {FieldManager}}
	return k.do(ctx, http.MethodPatch, k.path(r, name)+"?"+q.Encode(), "application/merge-patch+json", body, nil)
}

func (k *Kube) Apply(ctx context.Context, r Resource, obj Object) error {
	body, err := json.Marshal(obj)
	if err != nil {
		return err
	}
	q := url.Values{"fieldManager": {FieldManager}, "force": {"true"}}
	return k.do(ctx, http.MethodPatch, k.path(r, obj.Name())+"?"+q.Encode(), "application/apply-patch+yaml", body, nil)
}

func (k *Kube) Create(ctx context.Context, r Resource, obj Object) error {
	if w := k.workflows(r); w != nil {
		return w.Create(ctx, obj)
	}
	body, err := json.Marshal(obj)
	if err != nil {
		return err
	}
	q := url.Values{"fieldManager": {FieldManager}}
	return k.do(ctx, http.MethodPost, k.path(r, "")+"?"+q.Encode(), "application/json", body, nil)
}

func (k *Kube) Get(ctx context.Context, r Resource, name string) (Object, error) {
	if w := k.workflows(r); w != nil {
		return w.Get(ctx, name)
	}
	var obj Object
	if err := k.do(ctx, http.MethodGet, k.path(r, name), "", nil, &obj); err != nil {
		return nil, err
	}
	return obj, nil
}

func (k *Kube) List(ctx context.Context, r Resource, selector string) ([]Object, error) {
	if w := k.workflows(r); w != nil {
		return w.List(ctx, selector)
	}
	var list struct {
		Items []Object `json:"items"`
	}
	q := url.Values{}
	if selector != "" {
		q.Set("labelSelector", selector)
	}
	if err := k.do(ctx, http.MethodGet, k.path(r, "")+"?"+q.Encode(), "", nil, &list); err != nil {
		return nil, err
	}
	return list.Items, nil
}

func (k *Kube) DeleteUnchanged(ctx context.Context, r Resource, name, resourceVersion string) error {
	if w := k.workflows(r); w != nil {
		return w.DeleteUnchanged(ctx, name, resourceVersion)
	}
	body, err := json.Marshal(map[string]any{
		"apiVersion":    "v1",
		"kind":          "DeleteOptions",
		"preconditions": map[string]any{"resourceVersion": resourceVersion},
	})
	if err != nil {
		return err
	}
	err = k.do(ctx, http.MethodDelete, k.path(r, name), "application/json", body, nil)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	return err
}

func (k *Kube) Delete(ctx context.Context, r Resource, name string) error {
	if w := k.workflows(r); w != nil {
		return w.Delete(ctx, name)
	}
	err := k.do(ctx, http.MethodDelete, k.path(r, name), "", nil, nil)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	return err
}
