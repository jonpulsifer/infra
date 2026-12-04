package fleet

import "time"

const AttestedPortTTL = time.Hour

func fresh(at, now time.Time, ttl time.Duration) bool {
	return !at.IsZero() && at.Sub(now) < time.Minute && now.Sub(at) < ttl
}
