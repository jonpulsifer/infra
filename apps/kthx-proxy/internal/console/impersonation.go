package console

import (
	"encoding/json"
	"io"
	"net/http"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/jonpulsifer/infra/apps/kthx-proxy/internal/people"
)

const viewPrefix = "/member-view/"

var viewID = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$`)

func viewSurface(p string) string {
	if path.Clean(p) != p || strings.ContainsAny(p, `\%`) {
		return ""
	}
	switch {
	case p == "/internal/auth/session", strings.HasPrefix(p, "/internal/commands/"), strings.HasPrefix(p, "/internal/streams/"):
		return "engine"
	case p == "/api/kthx-grants", p == "/api/kthx-sites", strings.HasPrefix(p, "/api/kthx-sites/"):
		if !strings.HasSuffix(p, "/handoff") {
			return "sites"
		}
	case strings.HasPrefix(p, "/api/mate/"):
		section, _, _ := strings.Cut(strings.TrimPrefix(p, "/api/mate/"), "/")
		switch section {
		case "impersonations", "internal", "rex", "rex-local", "deckhand", "admin":
			return ""
		}
		return "crew"
	}
	return ""
}

func (h *Handler) memberView(req *http.Request, actor *caller) (*caller, time.Time) {
	id, rest, ok := strings.Cut(strings.TrimPrefix(req.URL.Path, viewPrefix), "/")
	p := "/" + rest
	surface := viewSurface(p)
	if !ok || !viewID.MatchString(id) || surface == "" || actor == nil || actor.role != "admin" || h.cfg.MateUpstream == nil {
		return nil, time.Time{}
	}
	tok, err := h.tokenFor(h.cfg.MateToken)
	if err != nil {
		return nil, time.Time{}
	}
	u := *h.cfg.MateUpstream
	u.Path = strings.TrimRight(u.Path, "/") + "/api/internal/impersonations/" + id
	lookup, err := http.NewRequestWithContext(req.Context(), http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, time.Time{}
	}
	lookup.Host = req.Host
	lookup.Header.Set("X-Mate-Proxy-Auth", "Bearer "+tok)
	lookup.Header.Set("X-Mate-Person", actor.person.ID)
	lookup.Header.Set("X-Mate-Login", actor.login)
	resp, err := h.sessionClient.Do(lookup)
	if err != nil {
		return nil, time.Time{}
	}
	defer resp.Body.Close()
	var target struct {
		ID        string `json:"id"`
		Name      string `json:"name"`
		Login     string `json:"login"`
		ExpiresAt int64  `json:"expiresAt"`
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&target) != nil {
		return nil, time.Time{}
	}
	expires := time.UnixMilli(target.ExpiresAt)
	if !time.Now().Before(expires) || target.ID == "" || target.ID == actor.person.ID || target.Login == "" || strings.EqualFold(target.Login, actor.login) || displayName(target.Name) == "" {
		return nil, time.Time{}
	}
	h.logger.Info("console impersonation request", "actor", actor.person.ID, "target", target.ID, "view", id, "method", req.Method, "surface", surface)
	req.URL.Path, req.URL.RawPath = p, ""
	for _, key := range []string{"Cookie", "Authorization", "Tailscale-User-Profile-Pic"} {
		req.Header.Del(key)
	}
	if surface == "crew" {
		req.Header.Set("X-Mate-Member-View", id)
	}
	return &caller{person: people.Person{ID: target.ID, Name: target.Name}, login: target.Login, role: "member"}, expires
}
