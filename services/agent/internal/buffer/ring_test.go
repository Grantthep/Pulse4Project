package buffer

import (
	"testing"
	"time"

	"github.com/Grantthep/Pulse4Project/services/agent/internal/collect"
)

func at(i int) collect.Sample { return collect.Sample{TS: time.Unix(int64(i), 0)} }

func TestRingKeepsOrderAndBound(t *testing.T) {
	r := New(3)
	for i := range 5 {
		r.Push(at(i))
	}
	if r.Len() != 3 {
		t.Fatalf("len = %d, want 3", r.Len())
	}
	if r.Dropped() != 2 {
		t.Fatalf("dropped = %d, want 2", r.Dropped())
	}
	got := r.Peek(10)
	for i, s := range got {
		if s.TS.Unix() != int64(i+2) {
			t.Fatalf("item %d = %d, want %d (oldest evicted first)", i, s.TS.Unix(), i+2)
		}
	}
}

func TestRingDiscard(t *testing.T) {
	r := New(4)
	for i := range 4 {
		r.Push(at(i))
	}
	r.Discard(3)
	r.Push(at(10))
	got := r.Peek(5)
	if len(got) != 2 || got[0].TS.Unix() != 3 || got[1].TS.Unix() != 10 {
		t.Fatalf("got %v", got)
	}
	r.Discard(99)
	if r.Len() != 0 || len(r.Peek(1)) != 0 {
		t.Fatal("discard past the end must empty the ring")
	}
}

func TestRingMemoryIsBounded(t *testing.T) {
	r := New(1440)
	for i := range 100_000 {
		r.Push(at(i))
	}
	if r.Len() != 1440 || cap(r.items) != 1440 {
		t.Fatalf("len=%d cap=%d", r.Len(), cap(r.items))
	}
	if r.Dropped() != 100_000-1440 {
		t.Fatalf("dropped = %d", r.Dropped())
	}
}
