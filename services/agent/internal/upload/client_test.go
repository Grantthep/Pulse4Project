package upload

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/Grantthep/Pulse4Project/services/agent/internal/collect"
)

func samples(n int) []collect.Sample {
	out := make([]collect.Sample, n)
	for i := range out {
		v := float64(i)
		out[i] = collect.Sample{TS: time.Unix(int64(1_800_000_000+i*60), 0).UTC(), CPUPct: &v}
	}
	return out
}

func TestSendSuccessAndHeaders(t *testing.T) {
	var got payload
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/agent/metrics" || r.Header.Get("Authorization") != "Agent cpa_x" {
			t.Errorf("path=%s auth=%s", r.URL.Path, r.Header.Get("Authorization"))
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte(`{"accepted":30,"duplicates":0,"next_upload_after_s":300}`))
	}))
	defer srv.Close()
	c := &Client{BaseURL: srv.URL, Token: "cpa_x", HTTP: srv.Client(), UA: "test"}
	res, err := c.Send(context.Background(), Info{Hostname: "h"}, samples(45))
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Samples) != MaxBatch {
		t.Fatalf("sent %d samples, want at most %d", len(got.Samples), MaxBatch)
	}
	if res.Accepted != 30 || res.NextUploadAfter != 5*time.Minute {
		t.Fatalf("res = %+v", res)
	}
}

func TestSendStatusMapping(t *testing.T) {
	cases := []struct {
		status int
		header string
		check  func(error) bool
	}{
		{401, "", func(e error) bool { return errors.Is(e, ErrStop) }},
		{403, "", func(e error) bool { return errors.Is(e, ErrStop) }},
		{422, "", func(e error) bool { return errors.Is(e, ErrRejected) }},
		{429, "17", func(e error) bool { var r *RetryError; return errors.As(e, &r) && r.After == 17*time.Second }},
		{503, "", func(e error) bool {
			var r *RetryError
			return e != nil && !errors.Is(e, ErrStop) && !errors.As(e, &r)
		}},
	}
	for _, tc := range cases {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			if tc.header != "" {
				w.Header().Set("Retry-After", tc.header)
			}
			w.WriteHeader(tc.status)
		}))
		c := &Client{BaseURL: srv.URL, Token: "t", HTTP: srv.Client()}
		_, err := c.Send(context.Background(), Info{}, samples(1))
		if !tc.check(err) {
			t.Errorf("status %d: unexpected error %v", tc.status, err)
		}
		srv.Close()
	}
}

func TestBackoffGrowsAndCaps(t *testing.T) {
	b := Backoff{Base: 30 * time.Second, Max: 30 * time.Minute, Rand: func() float64 { return 1 }}
	want := []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 4 * time.Minute}
	for i, w := range want {
		if got := b.Next(); got != w {
			t.Fatalf("attempt %d = %v, want %v", i, got, w)
		}
	}
	for range 30 {
		if d := b.Next(); d > 30*time.Minute {
			t.Fatalf("backoff %v exceeds cap", d)
		}
	}
	b.Reset()
	if got := b.Next(); got != 30*time.Second {
		t.Fatalf("after reset = %v", got)
	}
	low := Backoff{Base: 30 * time.Second, Max: time.Minute, Rand: func() float64 { return 0 }}
	if got := low.Next(); got != 15*time.Second {
		t.Fatalf("jitter floor = %v, want 15s", got)
	}
}
