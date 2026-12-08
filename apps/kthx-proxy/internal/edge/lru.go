package edge

import (
	"container/list"
	"sync"
	"time"
)

type cacheEntry struct {
	key       string
	value     any
	size      int
	expiresAt time.Time
}

type ByteCache struct {
	mu       sync.Mutex
	maxBytes int
	used     int
	order    *list.List
	items    map[string]*list.Element
	now      func() time.Time
}

func NewByteCache(maxBytes int) *ByteCache {
	if maxBytes <= 0 {
		maxBytes = 64 << 20
	}
	return &ByteCache{
		maxBytes: maxBytes,
		order:    list.New(),
		items:    make(map[string]*list.Element),
		now:      time.Now,
	}
}

func (c *ByteCache) Get(key string) (any, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()

	elem, ok := c.items[key]
	if !ok {
		return nil, false
	}
	ent := elem.Value.(*cacheEntry)
	if !ent.expiresAt.IsZero() && c.now().After(ent.expiresAt) {
		c.removeElement(elem)
		return nil, false
	}
	c.order.MoveToFront(elem)
	return ent.value, true
}

func (c *ByteCache) Set(key string, value any, size int, ttl time.Duration) {
	if size <= 0 {
		size = 64
	}
	if size > c.maxBytes/4 {
		return
	}

	var exp time.Time
	if ttl > 0 {
		exp = c.now().Add(ttl)
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	if elem, ok := c.items[key]; ok {
		ent := elem.Value.(*cacheEntry)
		c.used -= ent.size
		ent.value = value
		ent.size = size
		ent.expiresAt = exp
		c.used += size
		c.order.MoveToFront(elem)
	} else {
		elem := c.order.PushFront(&cacheEntry{
			key:       key,
			value:     value,
			size:      size,
			expiresAt: exp,
		})
		c.items[key] = elem
		c.used += size
	}

	for c.used > c.maxBytes {
		back := c.order.Back()
		if back == nil {
			break
		}
		c.removeElement(back)
	}
}

func (c *ByteCache) removeElement(elem *list.Element) {
	ent := elem.Value.(*cacheEntry)
	c.order.Remove(elem)
	delete(c.items, ent.key)
	c.used -= ent.size
}
