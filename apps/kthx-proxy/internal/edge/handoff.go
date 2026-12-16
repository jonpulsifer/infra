package edge

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

const HouseholdCookieName = "__Host-kthx_hh"

type HouseholdPerson struct {
	ID    string
	Name  string
	Login string
	Epoch string
}

type handoffClaims struct {
	Site  string `json:"s"`
	ID    string `json:"id"`
	Name  string `json:"n"`
	Login string `json:"l,omitempty"`
	Epoch string `json:"a"`
	Exp   int64  `json:"e"`
}

func VerifyHouseholdCookie(r *http.Request, site, meKey, mePrevKey string, now time.Time) (HouseholdPerson, bool) {
	if r == nil || site == "" || (meKey == "" && mePrevKey == "") {
		return HouseholdPerson{}, false
	}
	var matching []string
	for _, c := range r.Cookies() {
		if c.Name == HouseholdCookieName {
			matching = append(matching, c.Value)
		}
	}
	if len(matching) != 1 {
		return HouseholdPerson{}, false
	}
	return verifyHouseholdValue(matching[0], site, meKey, mePrevKey, now.Unix())
}

func verifyHouseholdValue(raw, site, meKey, mePrevKey string, nowUnix int64) (HouseholdPerson, bool) {
	parts := strings.Split(raw, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return HouseholdPerson{}, false
	}
	payload, sig := parts[0], parts[1]
	if !matchesHMAC(meKey, payload, sig) && (mePrevKey == "" || !matchesHMAC(mePrevKey, payload, sig)) {
		return HouseholdPerson{}, false
	}
	decoded, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil {
		return HouseholdPerson{}, false
	}
	var claims handoffClaims
	if err := json.Unmarshal(decoded, &claims); err != nil {
		return HouseholdPerson{}, false
	}
	if claims.Site != site || claims.ID == "" || claims.Name == "" || claims.Exp < nowUnix {
		return HouseholdPerson{}, false
	}
	return HouseholdPerson{
		Epoch: claims.Epoch,
		ID:    claims.ID,
		Name:  claims.Name,
		Login: strings.ToLower(strings.TrimSpace(claims.Login)),
	}, true
}

func matchesHMAC(key, payload, sig string) bool {
	if key == "" {
		return false
	}
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte("hh:"))
	mac.Write([]byte(payload))
	expected := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(sig), []byte(expected))
}
