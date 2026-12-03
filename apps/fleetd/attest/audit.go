package attest

import (
	"encoding/json"
	"io"
	"sync"
	"time"
)

type Audit struct {
	W    io.Writer
	Site string
	Now  func() time.Time
	mu   sync.Mutex
}

type AuditEntry struct {
	Event    string `json:"event"`
	Site     string `json:"site"`
	Node     string `json:"node,omitempty"`
	Serial   string `json:"serial,omitempty"`
	Class    string `json:"class,omitempty"`
	Status   string `json:"status,omitempty"`
	Approver string `json:"approver,omitempty"`
	Workflow string `json:"workflow,omitempty"`
	Reason   string `json:"reason,omitempty"`
	TS       string `json:"ts"`
}

const (
	auditVerdict = "attest.verdict"
	auditIssue   = "attest.issue"
	auditRenew   = "attest.renew"
	auditCheck   = "attest.check"
	auditPCR0    = "attest.pcr0"
	auditInstall = "attest.install"
	auditIntake  = "attest.intake"
)

func (a *Audit) Emit(e AuditEntry) {
	if a == nil || a.W == nil {
		return
	}
	e.Site = a.Site
	now := time.Now
	if a.Now != nil {
		now = a.Now
	}
	e.TS = now().UTC().Format(time.RFC3339)
	b, err := json.Marshal(e)
	if err != nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	_, _ = a.W.Write(append(b, '\n'))
}
