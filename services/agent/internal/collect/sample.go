// Package collect reads host metrics. Linux reads /proc and statfs; Windows uses kernel32.
// Every collector is pure parsing over injectable sources, so tests run on fakes.
package collect

import "time"

// Sample is one point in time. Nil fields were not available on this platform or this tick.
type Sample struct {
	TS           time.Time `json:"ts"`
	CPUPct       *float64  `json:"cpu_pct,omitempty"`
	MemPct       *float64  `json:"mem_pct,omitempty"`
	MemUsedBytes *uint64   `json:"mem_used_bytes,omitempty"`
	DiskPct      *float64  `json:"disk_pct,omitempty"`
	NetRxBps     *uint64   `json:"net_rx_bps,omitempty"`
	NetTxBps     *uint64   `json:"net_tx_bps,omitempty"`
	UptimeS      *uint64   `json:"uptime_s,omitempty"`
}

// Collector produces samples. The first call primes rate counters (CPU, network), so its
// CPU and network fields may be nil.
type Collector interface {
	Collect(now time.Time) (Sample, error)
}

func f64(v float64) *float64 { return &v }
func u64(v uint64) *uint64   { return &v }

// clampPct keeps rounding noise inside 0..100 (the server rejects anything else).
func clampPct(v float64) float64 {
	switch {
	case v < 0:
		return 0
	case v > 100:
		return 100
	}
	return float64(int64(v*10+0.5)) / 10
}
