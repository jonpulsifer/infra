package edge

import (
	"testing"
	"time"
)

func TestByteCacheEvictionAndTTL(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	cache := NewByteCache(100)
	cache.now = func() time.Time { return now }

	cache.Set("a", "va", 25, time.Minute)
	cache.Set("b", "vb", 25, time.Minute)
	cache.Set("c", "vc", 25, time.Minute)
	cache.Set("d", "vd", 25, time.Minute)

	if _, ok := cache.Get("a"); !ok {
		t.Fatal("expected key a to still be present")
	}

	cache.Set("e", "ve", 25, time.Minute)
	if _, ok := cache.Get("b"); ok {
		t.Fatal("expected least recently used key b to be evicted")
	}
	if _, ok := cache.Get("a"); !ok {
		t.Fatal("expected recently promoted key a to stay cached")
	}

	cache.Set("huge", "vhuge", 30, time.Minute)
	if _, ok := cache.Get("huge"); ok {
		t.Fatal("expected oversized entry (> maxBytes/4) to be skipped")
	}

	now = now.Add(2 * time.Minute)
	if _, ok := cache.Get("a"); ok {
		t.Fatal("expected key a to expire after TTL")
	}
}
