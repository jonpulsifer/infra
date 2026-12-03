package main

import (
	"slices"
	"time"
)

const (
	historyStep = time.Minute
	historyMax  = 240
)

const (
	pitSeries = iota
	setSeries
	probeSeries
	seriesCount = probeSeries + 3
)

type bucket [seriesCount]int

func emptyBucket() bucket {
	var b bucket
	for i := range b {
		b[i] = probeUnplugged
	}
	return b
}

func (b bucket) merge(later bucket) bucket {
	if later[setSeries] != probeUnplugged {
		return later
	}
	return b
}

type history struct {
	step    time.Duration
	buckets []bucket
}

func newHistory() history {
	return history{step: historyStep}
}

func (h history) index(elapsed time.Duration) int {
	return int(max(elapsed, 0) / h.step)
}

func (h *history) advance(elapsed time.Duration) {
	for h.index(elapsed) >= historyMax {
		h.compact()
	}
	for len(h.buckets) <= h.index(elapsed) {
		h.buckets = append(h.buckets, emptyBucket())
	}
}

func (h *history) compact() {
	merged := make([]bucket, 0, (len(h.buckets)+1)/2)
	for i := 0; i < len(h.buckets); i += 2 {
		b := h.buckets[i]
		if i+1 < len(h.buckets) {
			b = b.merge(h.buckets[i+1])
		}
		merged = append(merged, b)
	}
	h.buckets = merged
	h.step *= 2
}

func (h *history) record(elapsed time.Duration, reading bucket) {
	h.advance(elapsed)
	h.buckets[h.index(elapsed)] = reading
}

func (h history) at(elapsed time.Duration) history {
	h.buckets = slices.Clone(h.buckets)
	h.advance(elapsed)
	return h
}
