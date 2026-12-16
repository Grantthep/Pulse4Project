//go:build !linux && !windows

package collect

import (
	"errors"
	"time"
)

type unsupported struct{}

// New returns a collector that reports an error: only Linux and Windows are supported.
func New(string) Collector { return unsupported{} }

func (unsupported) Collect(now time.Time) (Sample, error) {
	return Sample{TS: now.UTC()}, errors.New("this operating system is not supported")
}
