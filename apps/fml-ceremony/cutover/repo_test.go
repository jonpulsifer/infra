package cutover

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const repoRoot = "../../.."

func TestJWKSPublishesNoDuplicateKid(t *testing.T) {
	for _, cluster := range clusterName {
		path := filepath.Join(repoRoot, "terraform", "pki", "oidc", cluster, "jwks.json")
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var doc struct {
			Keys []struct{ Kid string } `json:"keys"`
		}
		if err := json.Unmarshal(raw, &doc); err != nil {
			t.Fatal(err)
		}
		seen := map[string]bool{}
		for _, k := range doc.Keys {
			if seen[k.Kid] {
				t.Errorf("%s publishes kid %q twice", path, k.Kid)
			}
			seen[k.Kid] = true
		}
	}
}

func TestCutoverDocMatchesTheCheckedPlan(t *testing.T) {
	raw, err := os.ReadFile("CUTOVER.md")
	if err != nil {
		t.Fatal(err)
	}
	doc := string(raw)
	at := 0
	for i, step := range RunbookPlan {
		idx := strings.Index(doc[at:], step)
		if idx < 0 {
			t.Fatalf("CUTOVER.md does not list step %d %q in order", i+1, step)
		}
		at += idx + len(step)
	}
}

func TestCertChangesRouteToThisWorkflow(t *testing.T) {
	ciRaw, err := os.ReadFile(filepath.Join(repoRoot, ".github", "workflows", "ci.yml"))
	if err != nil {
		t.Fatal(err)
	}
	planRaw, err := os.ReadFile(filepath.Join(repoRoot, "scripts", "ci-plan.ts"))
	if err != nil {
		t.Fatal(err)
	}
	ci := string(ciRaw)
	plan := string(planRaw)
	for _, want := range []string{"pull_request:", "push:", "scripts/ci-plan.ts"} {
		if !strings.Contains(ci, want) {
			t.Errorf(".github/workflows/ci.yml is missing %q", want)
		}
	}
	for _, want := range []string{"terraform/pki/certs/", "apps/fml-ceremony", "apps/fml-attest", "apps/fml-pki"} {
		if !strings.Contains(plan, want) {
			t.Errorf("scripts/ci-plan.ts does not route %q; a certificate change would run no jobs and go green", want)
		}
	}
}
