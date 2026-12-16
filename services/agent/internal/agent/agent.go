// Package agent runs the sample and upload loops.
package agent

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/Grantthep/Pulse4Project/services/agent/internal/buffer"
	"github.com/Grantthep/Pulse4Project/services/agent/internal/collect"
	"github.com/Grantthep/Pulse4Project/services/agent/internal/upload"
)

// Sender is the upload client (an interface so tests can fake the API).
type Sender interface {
	Send(ctx context.Context, info upload.Info, samples []collect.Sample) (upload.Result, error)
}

// Agent samples on one timer and uploads on another, buffering in between.
type Agent struct {
	Collector   collect.Collector
	Sender      Sender
	Buffer      *buffer.Ring
	Info        upload.Info
	Log         *slog.Logger
	SampleEvery time.Duration // 60s
	UploadEvery time.Duration // 5m; the server can change it
	Backlog     time.Duration // delay between batches while a backlog drains (60s)
	Backoff     upload.Backoff
	Now         func() time.Time

	lastErr *string
}

// Run blocks until ctx is cancelled (graceful: one last upload attempt) or the token is rejected.
func (a *Agent) Run(ctx context.Context) error {
	if a.Now == nil {
		a.Now = time.Now
	}
	// Prime rate counters; the first CPU and network readings need a previous value.
	_, _ = a.Collector.Collect(a.Now())

	sample := time.NewTicker(a.SampleEvery)
	defer sample.Stop()
	up := time.NewTimer(a.UploadEvery)
	defer up.Stop()

	for {
		select {
		case <-ctx.Done():
			a.flush()
			return nil
		case <-sample.C:
			s, err := a.Collector.Collect(a.Now())
			if err != nil {
				a.Log.Warn("collect failed", "error", err)
				a.setErr("collect: " + err.Error())
				continue
			}
			a.Buffer.Push(s)
		case <-up.C:
			next, err := a.UploadOnce(ctx)
			if errors.Is(err, upload.ErrStop) {
				a.Log.Error("the API rejected this agent's token (unknown or revoked); stopping")
				return err
			}
			up.Reset(next)
		}
	}
}

// UploadOnce sends the oldest batch and returns when to try again.
func (a *Agent) UploadOnce(ctx context.Context) (time.Duration, error) {
	batch := a.Buffer.Peek(upload.MaxBatch)
	if len(batch) == 0 {
		return a.UploadEvery, nil
	}
	info := a.Info
	info.Health = &upload.Health{Buffered: a.Buffer.Len(), Dropped: a.Buffer.Dropped(), LastError: a.lastErr}
	cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	res, err := a.Sender.Send(cctx, info, batch)

	var retry *upload.RetryError
	switch {
	case err == nil:
		a.Buffer.Discard(len(batch))
		a.Backoff.Reset()
		a.lastErr = nil
		next := res.NextUploadAfter
		if next <= 0 {
			next = a.UploadEvery
		}
		if a.Buffer.Len() > 0 && a.Backlog < next {
			next = a.Backlog // drain a backlog one batch per minute (server rate limit)
		}
		a.Log.Debug("uploaded", "accepted", res.Accepted, "duplicates", res.Duplicates, "left", a.Buffer.Len())
		return next, nil
	case errors.Is(err, upload.ErrStop):
		return 0, err
	case errors.Is(err, upload.ErrRejected):
		// Bad data would block the queue forever; drop this batch and move on.
		a.Buffer.Discard(len(batch))
		a.setErr(err.Error())
		a.Log.Warn("batch rejected; dropped", "samples", len(batch), "error", err)
		return a.Backlog, err
	case errors.As(err, &retry):
		return retry.After, err
	default:
		d := a.Backoff.Next()
		a.setErr(err.Error())
		a.Log.Warn("upload failed; will retry", "in", d.Round(time.Second), "error", err, "buffered", a.Buffer.Len())
		return d, err
	}
}

func (a *Agent) flush() {
	if a.Buffer.Len() == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := a.UploadOnce(ctx); err != nil {
		a.Log.Info("final upload skipped", "error", err, "lost", a.Buffer.Len())
	}
}

func (a *Agent) setErr(s string) {
	if len(s) > 200 {
		s = s[:200]
	}
	a.lastErr = &s
}
