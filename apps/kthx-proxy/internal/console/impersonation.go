package console

import (
	"context"
	"encoding/json"
	"errors"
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

type memberRequest struct {
	request *http.Request
	target  *caller
	cancel  context.CancelFunc
}

type memberIdentity struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Login     string `json:"login"`
	ExpiresAt int64  `json:"expiresAt"`
}

func guardMemberResponse(resp *http.Response) error {
	if resp.Request == nil || resp.Request.Header.Get("X-Mate-Member-View") == "" {
		return nil
	}
	resp.Header.Del("Set-Cookie")
	resp.Header.Set("Cache-Control", "no-store")
	if resp.StatusCode >= 300 && resp.StatusCode < 400 && resp.Header.Get("Location") != "" {
		return errors.New("member view cannot follow an upstream redirect")
	}
	return nil
}

func (h *Handler) lookupMember(lookup *http.Request) (memberIdentity, bool) {
	var target memberIdentity
	resp, err := h.sessionClient.Do(lookup)
	if err != nil {
		return target, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&target) != nil {
		return target, false
	}
	return target, time.Now().Before(time.UnixMilli(target.ExpiresAt))
}

func (h *Handler) watchMember(lookup *http.Request, target memberIdentity, cancel context.CancelFunc) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-lookup.Context().Done():
			return
		case <-ticker.C:
			if current, ok := h.lookupMember(lookup); !ok || current != target {
				cancel()
				return
			}
		}
	}
}

func (h *Handler) memberView(req *http.Request, actor *caller) *memberRequest {
	id, rest, ok := strings.Cut(strings.TrimPrefix(req.URL.Path, viewPrefix), "/")
	p := "/" + rest
	surface := viewSurface(p)
	if !ok || !viewID.MatchString(id) || surface == "" || actor == nil || actor.role != "admin" || h.cfg.MateUpstream == nil {
		return nil
	}
	tok, err := h.tokenFor(h.cfg.MateToken)
	if err != nil {
		return nil
	}
	u := *h.cfg.MateUpstream
	u.Path = strings.TrimRight(u.Path, "/") + "/api/internal/impersonations/" + id
	lookup, err := http.NewRequestWithContext(req.Context(), http.MethodGet, u.String(), nil)
	if err != nil {
		return nil
	}
	lookup.Host = req.Host
	lookup.Header.Set("X-Mate-Proxy-Auth", "Bearer "+tok)
	lookup.Header.Set("X-Mate-Person", actor.person.ID)
	lookup.Header.Set("X-Mate-Login", actor.login)
	target, ok := h.lookupMember(lookup)
	if !ok || target.ID == "" || target.ID == actor.person.ID || target.Login == "" || strings.EqualFold(target.Login, actor.login) || displayName(target.Name) == "" {
		return nil
	}
	h.logger.Info("console impersonation request", "actor", actor.person.ID, "target", target.ID, "view", id, "method", req.Method, "surface", surface)
	req.URL.Path, req.URL.RawPath = p, ""
	for _, key := range []string{"Cookie", "Authorization", "Tailscale-User-Profile-Pic"} {
		req.Header.Del(key)
	}
	req.Header.Set("X-Mate-Member-View", id)
	ctx, cancel := context.WithDeadline(req.Context(), time.UnixMilli(target.ExpiresAt))
	go h.watchMember(lookup.WithContext(ctx), target, cancel)
	return &memberRequest{
		request: req.WithContext(ctx),
		target:  &caller{person: people.Person{ID: target.ID, Name: target.Name}, login: target.Login, role: "member"},
		cancel:  cancel,
	}
}
