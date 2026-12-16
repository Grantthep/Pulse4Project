package agent

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/Grantthep/Pulse4Project/services/agent/internal/buffer"
	"github.com/Grantthep/Pulse4Project/services/agent/internal/collect"
	"github.com/Grantthep/Pulse4Project/services/agent/internal/upload"
)

type fakeCollector struct{ n int }

func (f *fakeCollector) Collect(now time.Time) (collect.Sample, error) {
	f.n++
	v := float64(f.n)
	return collect.Sample{TS: now, CPUPct: &v}, nil
}

type fakeSender struct {
	mu      sync.Mutex
	errs    []error // returned in order; nil = success
	batches [][]collect.Sample
	infos   []upload.Info
}

func (f *fakeSender) Send(_ context.Context, info upload.Info, s []collect.Sample) (upload.Result, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.infos = append(f.infos, info)
	var err error
	if len(f.errs) > 0 {
		err, f.errs = f.errs[0], f.errs[1:]
	}
	if err != nil {
		return upload.Result{}, err
	}
	f.batches = append(f.batches, append([]collect.Sample(nil), s...))
	return upload.Result{Accepted: len(s), NextUploadAfter: 5 * time.Minute}, nil
}

func newAgent(s *fakeSender, capacity int) *Agent {
	return &Agent{
		Collector:   &fakeCollector{},
		Sender:      s,
		Buffer:      buffer.New(capacity),
		Log:         slog.New(slog.NewTextHandler(io.Discard, nil)),
		SampleEvery: time.Millisecond,
		UploadEvery: 5 * time.Minute,
		Backlog:     time.Minute,
		Backoff:     upload.Backoff{Base: 30 * time.Second, Max: 30 * time.Minute, Rand: func() float64 { return 1 }},
	}
}

func fill(a *Agent, n int) {
	for i := range n {
		v := float64(i)
		a.Buffer.Push(collect.Sample{TS: time.Unix(int64(i), 0), CPUPct: &v})
	}
}

func TestUploadKeepsSamplesOnFailureAndBacksOff(t *testing.T) {
	s := &fakeSender{errs: []error{errors.New("connection refused"), errors.New("timeout")}}
	a := newAgent(s, 100)
	fill(a, 5)
	d1, _ := a.UploadOnce(context.Background())
	d2, _ := a.UploadOnce(context.Background())
	if d1 != 30*time.Second || d2 != time.Minute {
		t.Fatalf("backoff = %v, %v", d1, d2)
	}
	if a.Buffer.Len() != 5 {
		t.Fatalf("samples lost on failure: %d left", a.Buffer.Len())
	}
	d3, err := a.UploadOnce(context.Background())
	if err != nil || d3 != 5*time.Minute || a.Buffer.Len() != 0 {
		t.Fatalf("after recovery: d=%v err=%v left=%d", d3, err, a.Buffer.Len())
	}
	if h := s.infos[2].Health; h == nil || h.LastError == nil || *h.LastError != "timeout" {
		t.Fatalf("health should report the last error, got %+v", h)
	}
}

func TestBacklogDrainsInBatchesOfThirty(t *testing.T) {
	s := &fakeSender{}
	a := newAgent(s, 1440)
	fill(a, 75)
	var delays []time.Duration
	for a.Buffer.Len() > 0 {
		d, err := a.UploadOnce(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		delays = append(delays, d)
	}
	if len(s.batches) != 3 || len(s.batches[0]) != 30 || len(s.batches[2]) != 15 {
		t.Fatalf("batches = %d", len(s.batches))
	}
	if delays[0] != time.Minute || delays[2] != 5*time.Minute {
		t.Fatalf("delays = %v", delays)
	}
	// Oldest first, no gaps, no repeats.
	seen := map[int64]bool{}
	for _, b := range s.batches {
		for _, x := range b {
			if seen[x.TS.Unix()] {
				t.Fatalf("sample %d sent twice", x.TS.Unix())
			}
			seen[x.TS.Unix()] = true
		}
	}
	if len(seen) != 75 {
		t.Fatalf("sent %d distinct samples", len(seen))
	}
}

func TestRejectedBatchIsDropped(t *testing.T) {
	s := &fakeSender{errs: []error{upload.ErrRejected}}
	a := newAgent(s, 100)
	fill(a, 3)
	if _, err := a.UploadOnce(context.Background()); !errors.Is(err, upload.ErrRejected) {
		t.Fatal(err)
	}
	if a.Buffer.Len() != 0 {
		t.Fatal("a rejected batch must not block the queue")
	}
}

func TestRetryAfterIsHonoured(t *testing.T) {
	s := &fakeSender{errs: []error{&upload.RetryError{After: 42 * time.Second}}}
	a := newAgent(s, 100)
	fill(a, 1)
	if d, _ := a.UploadOnce(context.Background()); d != 42*time.Second {
		t.Fatalf("d = %v", d)
	}
}

func TestRunStopsOnRevokedToken(t *testing.T) {
	s := &fakeSender{errs: []error{upload.ErrStop}}
	a := newAgent(s, 100)
	a.UploadEvery = 20 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := a.Run(ctx); !errors.Is(err, upload.ErrStop) {
		t.Fatalf("Run = %v, want ErrStop", err)
	}
}

func TestRunShutsDownGracefullyWithFinalFlush(t *testing.T) {
	s := &fakeSender{}
	a := newAgent(s, 100)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- a.Run(ctx) }()
	time.Sleep(30 * time.Millisecond)
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Run did not return after cancel")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.batches) != 1 || len(s.batches[0]) == 0 {
		t.Fatalf("expected one final flush, got %d batches", len(s.batches))
	}
}
