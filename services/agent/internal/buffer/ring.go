// Package buffer holds samples while the API is unreachable, with a hard bound.
package buffer

import (
	"sync"

	"github.com/Grantthep/Pulse4Project/services/agent/internal/collect"
)

// Ring is a bounded FIFO. When full, the oldest sample is dropped and counted.
type Ring struct {
	mu      sync.Mutex
	items   []collect.Sample
	head    int // index of the oldest item
	size    int
	dropped uint64
}

// New returns a ring with the given capacity (at least 1).
func New(capacity int) *Ring {
	if capacity < 1 {
		capacity = 1
	}
	return &Ring{items: make([]collect.Sample, capacity)}
}

// Push appends a sample, evicting the oldest when full.
func (r *Ring) Push(s collect.Sample) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.size == len(r.items) {
		r.head = (r.head + 1) % len(r.items)
		r.size--
		r.dropped++
	}
	r.items[(r.head+r.size)%len(r.items)] = s
	r.size++
}

// Peek returns up to n of the oldest samples without removing them.
func (r *Ring) Peek(n int) []collect.Sample {
	r.mu.Lock()
	defer r.mu.Unlock()
	if n > r.size {
		n = r.size
	}
	out := make([]collect.Sample, n)
	for i := range n {
		out[i] = r.items[(r.head+i)%len(r.items)]
	}
	return out
}

// Discard removes up to n of the oldest samples (after a successful upload).
func (r *Ring) Discard(n int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if n > r.size {
		n = r.size
	}
	for i := range n {
		r.items[(r.head+i)%len(r.items)] = collect.Sample{}
	}
	r.head = (r.head + n) % len(r.items)
	r.size -= n
}

// Len is the number of buffered samples.
func (r *Ring) Len() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.size
}

// Dropped is how many samples were evicted because the buffer was full.
func (r *Ring) Dropped() uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.dropped
}
