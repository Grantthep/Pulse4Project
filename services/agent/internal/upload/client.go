// Package upload sends sample batches to the CloudPulse API.
package upload

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"strconv"
	"time"

	"github.com/Grantthep/Pulse4Project/services/agent/internal/collect"
)

// MaxBatch matches the server limit.
const MaxBatch = 30

// ErrStop means the token is unknown or revoked: retrying cannot help.
var ErrStop = errors.New("agent token rejected; stopping uploads")

// ErrRejected means the server refused this batch's content (HTTP 422): drop it, do not retry.
var ErrRejected = errors.New("batch rejected by the server")

// Info describes this host; sent with each batch.
type Info struct {
	Version  string  `json:"version,omitempty"`
	Hostname string  `json:"hostname,omitempty"`
	OS       string  `json:"os,omitempty"`
	Platform string  `json:"platform,omitempty"`
	Arch     string  `json:"arch,omitempty"`
	Health   *Health `json:"health,omitempty"`
}

// Health reports the agent's own state so the dashboard can show buffering and drops.
type Health struct {
	Buffered  int     `json:"buffered"`
	Dropped   uint64  `json:"dropped"`
	LastError *string `json:"last_error"`
}

// Result is a successful upload.
type Result struct {
	Accepted, Duplicates int
	NextUploadAfter      time.Duration
}

// RetryError carries a server-requested delay (HTTP 429 Retry-After).
type RetryError struct {
	After time.Duration
	Msg   string
}

func (e *RetryError) Error() string { return e.Msg }

// Client posts to <base>/agent/metrics.
type Client struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
	UA      string
}

type payload struct {
	Agent   Info             `json:"agent"`
	Samples []collect.Sample `json:"samples"`
}

// Send uploads one batch (at most MaxBatch samples).
func (c *Client) Send(ctx context.Context, info Info, samples []collect.Sample) (Result, error) {
	if len(samples) > MaxBatch {
		samples = samples[:MaxBatch]
	}
	body, err := json.Marshal(payload{Agent: info, Samples: samples})
	if err != nil {
		return Result{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/agent/metrics", bytes.NewReader(body))
	if err != nil {
		return Result{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Agent "+c.Token)
	req.Header.Set("User-Agent", c.UA)
	res, err := c.HTTP.Do(req)
	if err != nil {
		return Result{}, err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 8192))

	switch {
	case res.StatusCode == http.StatusAccepted || res.StatusCode == http.StatusOK:
		var out struct {
			Accepted        int `json:"accepted"`
			Duplicates      int `json:"duplicates"`
			NextUploadAfter int `json:"next_upload_after_s"`
		}
		if err := json.Unmarshal(raw, &out); err != nil {
			return Result{}, fmt.Errorf("bad response: %w", err)
		}
		next := time.Duration(out.NextUploadAfter) * time.Second
		return Result{Accepted: out.Accepted, Duplicates: out.Duplicates, NextUploadAfter: next}, nil
	case res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden:
		return Result{}, ErrStop
	case res.StatusCode == http.StatusUnprocessableEntity || res.StatusCode == http.StatusRequestEntityTooLarge:
		return Result{}, fmt.Errorf("%w: %s", ErrRejected, problemDetail(raw))
	case res.StatusCode == http.StatusTooManyRequests:
		after := 60 * time.Second
		if s, err := strconv.Atoi(res.Header.Get("Retry-After")); err == nil && s > 0 && s < 3600 {
			after = time.Duration(s) * time.Second
		}
		return Result{}, &RetryError{After: after, Msg: "rate limited"}
	default:
		return Result{}, fmt.Errorf("server returned HTTP %d", res.StatusCode)
	}
}

func problemDetail(raw []byte) string {
	var p struct {
		Detail string `json:"detail"`
		Code   string `json:"code"`
	}
	if json.Unmarshal(raw, &p) == nil && (p.Detail != "" || p.Code != "") {
		return p.Code + " " + p.Detail
	}
	return "no detail"
}

// Backoff is capped exponential backoff with full jitter.
type Backoff struct {
	Base, Max time.Duration
	attempt   int
	Rand      func() float64 // 0..1; defaults to math/rand
}

// Next returns the delay before the next retry and advances the attempt counter.
func (b *Backoff) Next() time.Duration {
	ceiling := b.Base << min(b.attempt, 20)
	if ceiling > b.Max || ceiling <= 0 {
		ceiling = b.Max
	}
	b.attempt++
	r := b.Rand
	if r == nil {
		r = rand.Float64
	}
	// Full jitter, but never below Base/2 so a fleet does not hammer the API.
	d := time.Duration(float64(ceiling) * r())
	if d < b.Base/2 {
		d = b.Base / 2
	}
	return d
}

// Reset is called after a success.
func (b *Backoff) Reset() { b.attempt = 0 }
