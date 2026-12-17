package people

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/tokens"
)

func TestRegistryLookupAndAdminRules(t *testing.T) {
	raw := []byte(`{
		"people": [
			{"id": "owner", "name": "Owner", "logins": ["Owner@Example.test"], "profile": "operator", "admin": true},
			{"id": "cooperator", "name": "Co-Operator", "logins": ["co@example.test"], "profile": "operator"},
			{"id": "member", "name": "Member", "logins": ["member@example.test"], "profile": "investigator"}
		]
	}`)
	reg, err := Parse(raw)
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	p, ok := reg.LookupLogin("  owner@example.test ")
	if !ok || p.ID != "owner" || !reg.IsAdmin(p) {
		t.Fatalf("unexpected owner lookup: ok=%v p=%+v admin=%v", ok, p, reg.IsAdmin(p))
	}

	co, ok := reg.LookupLogin("co@example.test")
	if !ok || reg.IsAdmin(co) {
		t.Fatalf("expected cooperator without explicit admin=true to be non-admin when explicit admin exists")
	}

	mem, ok := reg.LookupLogin("member@example.test")
	if !ok || reg.IsAdmin(mem) {
		t.Fatalf("expected member to be non-admin")
	}
}

func TestRegistryImplicitAdminWhenNoExplicitAdmin(t *testing.T) {
	raw := []byte(`{
		"people": [
			{"id": "owner", "name": "Owner", "logins": ["owner@example.test"], "profile": "operator"},
			{"id": "member", "name": "Member", "logins": ["member@example.test"], "profile": "investigator"}
		]
	}`)
	reg, err := Parse(raw)
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	owner, _ := reg.LookupLogin("owner@example.test")
	if !reg.IsAdmin(owner) {
		t.Fatal("expected operator to be implicit admin when no explicit admin is set")
	}
	member, _ := reg.LookupLogin("member@example.test")
	if reg.IsAdmin(member) {
		t.Fatal("expected investigator to be non-admin")
	}
}

func TestFileFallbackUsesOwnerNotProfile(t *testing.T) {
	file := filepath.Join(t.TempDir(), "people.json")
	data := []byte(`{"people":[
		{"id":"a","name":"A","logins":["a@example.test"],"profile":"member"},
		{"id":"b","name":"B","logins":["b@example.test"],"profile":"operator"},
		{"id":"c","name":"C","logins":["c@example.test"],"profile":"member","superAdmin":true}
	]}`)
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	store := NewStore(file, "", nil, WithFileOwner("A@example.test"))
	if err := store.Refresh(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, admin, ok := store.Lookup(t.Context(), "a@example.test"); !ok || !admin {
		t.Fatal("owner lost access")
	}
	if _, admin, ok := store.Lookup(t.Context(), "b@example.test"); !ok || admin {
		t.Fatal("operator profile granted admin")
	}
	if _, admin, ok := store.Lookup(t.Context(), "c@example.test"); !ok || !admin {
		t.Fatal("explicit registry grant lost")
	}
}

func TestStoreFetchesRemotePeopleWithToken(t *testing.T) {
	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("X-Mate-Proxy-Auth")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"people":[{"id":"alice","name":"Alice","logins":["alice@example.test"],"profile":"operator","admin":true}]}`))
	}))
	defer srv.Close()

	store := NewStore("", srv.URL, tokens.StaticSource("mate-jwt"))
	if err := store.Refresh(context.Background()); err != nil {
		t.Fatalf("Refresh() error = %v", err)
	}
	if gotAuth != "Bearer mate-jwt" {
		t.Fatalf("got auth %q, want Bearer mate-jwt", gotAuth)
	}
	p, admin, ok := store.Lookup(context.Background(), "alice@example.test")
	if !ok || !admin || p.ID != "alice" {
		t.Fatalf("unexpected lookup result: ok=%v admin=%v p=%+v", ok, admin, p)
	}
	primary, ok := store.PrimaryAdmin(context.Background())
	if !ok || primary.ID != "alice" {
		t.Fatalf("unexpected store primary admin: ok=%v p=%+v", ok, primary)
	}
}

func TestRegistryPrimaryAdmin(t *testing.T) {
	explicit, err := Parse([]byte(`{
		"people": [
			{"id": "co", "name": "Co", "logins": ["co@example.test"], "profile": "operator"},
			{"id": "owner", "name": "Owner", "logins": ["owner@example.test"], "profile": "operator", "admin": true}
		]
	}`))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if p, ok := explicit.PrimaryAdmin(); !ok || p.ID != "owner" {
		t.Fatalf("explicit PrimaryAdmin() = %+v, %v; want owner", p, ok)
	}

	implicit, err := Parse([]byte(`{
		"people": [
			{"id": "member", "name": "Member", "logins": ["member@example.test"], "profile": "builder"},
			{"id": "owner", "name": "Owner", "logins": ["owner@example.test"], "profile": "operator"}
		]
	}`))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if p, ok := implicit.PrimaryAdmin(); !ok || p.ID != "owner" {
		t.Fatalf("implicit PrimaryAdmin() = %+v, %v; want owner", p, ok)
	}

	none, err := Parse([]byte(`{
		"people": [
			{"id": "member", "name": "Member", "logins": ["member@example.test"], "profile": "builder"}
		]
	}`))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if p, ok := none.PrimaryAdmin(); ok {
		t.Fatalf("expected no primary admin, got %+v", p)
	}
}
