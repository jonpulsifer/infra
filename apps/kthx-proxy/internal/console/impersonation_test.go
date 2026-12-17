package console

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestMemberViewRequiresVerifiedOwnerAndForwardsOnlyMember(t *testing.T) {
	const id = "400f8418-70a8-4ab0-96dd-9b3e6a74a931"
	const prefix = viewPrefix + id
	for _, host := range []string{"kthx.tailnet.test", "kthx.lolwtf.ca"} {
		t.Run(host, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.URL.Path == "/internal/auth/session" && r.Header.Get("X-Kthx-Proxy-Auth") == "":
					if r.Header.Get("Cookie") != "__Host-kthx_session=test" || r.Host != "kthx.lolwtf.ca" {
						http.Error(w, "no session", 403)
						return
					}
					fmt.Fprint(w, `{"ok":true,"value":{"principal":{"kind":"human","personLogin":"alice@example.test","role":"admin"}}}`)
					return
				case r.URL.Path == "/api/internal/impersonations/"+id:
					if r.Header.Get("X-Mate-Proxy-Auth") != "Bearer mate-tok" || r.Header.Get("X-Mate-Login") != "alice@example.test" || r.Header.Get("X-Mate-Person") != "alice" || r.Host != host {
						t.Error("wrong actor")
					}
					fmt.Fprintf(w, `{"id":"bob","login":"bob@example.test","name":"Bob","expiresAt":%d}`, time.Now().Add(time.Minute).UnixMilli())
					return
				}
				if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" || r.Header.Get("Tailscale-User-Login") != "" {
					t.Error("actor credentials leaked")
				}
				switch r.URL.Path {
				case "/api/me":
					if r.Header.Get("X-Mate-Member-View") != id || r.Header.Get("X-Mate-Login") != "bob@example.test" || r.Header.Get("X-Mate-Person") != "bob" || r.Header.Get("X-Mate-Person-Name") != "Bob" {
						t.Error("wrong Crew identity")
					}
				case "/internal/auth/session", "/internal/commands/listApps", "/api/internal/sites/demo/files":
					if r.Header.Get("X-Kthx-Person-Id") != "bob" || r.Header.Get("X-Kthx-Person-Login") != "bob@example.test" || r.Header.Get("X-Kthx-Role") != "member" {
						t.Error("wrong member permissions")
					}
				default:
					http.NotFound(w, r)
					return
				}
				w.Header().Set("Set-Cookie", "foreign=session")
				w.WriteHeader(http.StatusNoContent)
			}))
			defer upstream.Close()
			h := newTestHandler(t, upstream, upstream, upstream)
			call := func(p, login string) int {
				r := httptest.NewRequest(http.MethodGet, "https://"+host+p, nil)
				r.RemoteAddr = "127.0.0.1:80"
				r.Header.Set("Tailscale-User-Login", login)
				r.Header.Set("Authorization", "Bearer ignored")
				r.Header.Set("X-Kthx-Role", "admin")
				if login == "alice@example.test" {
					r.Header.Set("Cookie", "__Host-kthx_session=test")
				}
				w := httptest.NewRecorder()
				h.ServeHTTP(w, r)
				if w.Header().Get("Set-Cookie") != "" {
					t.Error("member cookies must never change the signed-in account")
				}
				return w.Code
			}
			for _, p := range []string{"/internal/auth/session", "/api/mate/me", "/internal/commands/listApps", "/api/kthx-sites/demo/files"} {
				if code := call(prefix+p, "alice@example.test"); code != 204 {
					t.Errorf("%s: got %d", p, code)
				}
				if code := call(prefix+p, "bob@example.test"); code != 403 {
					t.Errorf("unverified actor on %s: got %d", p, code)
				}
			}
			for _, p := range []string{"/internal/auth/passkeys/add/begin", "/internal/auth/signout", "/api/mate/impersonations", "/api/mate/internal/people", "/api/mate/rex-local/targets", "/api/kthx-sites/demo/handoff", "/talk", "/api/mate/rex", "/mcp", "/cli", "/api/mate/../mate/me", prefix+"/api/mate/me"} {
				if code := call(prefix+p, "alice@example.test"); code != 403 {
					t.Errorf("forbidden surface %s: got %d", p, code)
				}
			}
			if code := call(viewPrefix+"400f8418-70a8-4ab0-96dd-9b3e6a74a932/api/mate/me", "alice@example.test"); code != 403 {
				t.Errorf("unknown view: got %d", code)
			}
		})
	}
}

func TestMemberStreamStopsWhenCrewRevokesView(t *testing.T) {
	t.Parallel()
	var revoked atomic.Bool
	expiry := time.Now().Add(time.Minute).UnixMilli()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if revoked.Load() {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		fmt.Fprintf(w, `{"id":"bob","login":"bob@example.test","name":"Bob","expiresAt":%d}`, expiry)
	}))
	defer upstream.Close()
	h := newTestHandler(t, upstream, upstream, upstream)
	r := httptest.NewRequest(http.MethodGet, "https://kthx.tailnet.test/member-view/400f8418-70a8-4ab0-96dd-9b3e6a74a931/api/mate/threads/test/events", nil)
	r.RemoteAddr = "127.0.0.1:80"
	r.Header.Set("Tailscale-User-Login", "alice@example.test")
	actor, _, _ := h.authenticateTailnet(r)
	view := h.memberView(r, actor)
	if view == nil {
		t.Fatal("view unavailable")
	}
	defer view.cancel()
	ctx := view.request.Context()
	if deadline, ok := ctx.Deadline(); !ok || deadline.UnixMilli() != expiry || ctx.Err() != nil {
		t.Fatal("stream did not inherit view lifetime")
	}
	revoked.Store(true)
	select {
	case <-ctx.Done():
	case <-time.After(12 * time.Second):
		t.Fatal("stream still active after revocation")
	}
}
