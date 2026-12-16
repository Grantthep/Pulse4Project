//go:build linux

package collect

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// Linux reads metrics from a proc filesystem and statfs on one mount point.
type Linux struct {
	Proc     fs.FS                                         // usually os.DirFS("/proc")
	DiskPath string                                        // mount point for disk usage, usually "/"
	Statfs   func(path string, st *syscall.Statfs_t) error // swappable for tests

	prevCPU  *CPUTimes
	prevNet  *NetCounters
	prevTime time.Time
}

// New returns the collector for this platform.
func New(diskPath string) Collector {
	if diskPath == "" {
		diskPath = "/"
	}
	return &Linux{Proc: os.DirFS("/proc"), DiskPath: filepath.Clean(diskPath), Statfs: syscall.Statfs}
}

func (l *Linux) Collect(now time.Time) (Sample, error) {
	s := Sample{TS: now.UTC().Truncate(time.Second)}
	var errs []error
	elapsed := now.Sub(l.prevTime).Seconds()

	if f, err := l.Proc.Open("stat"); err == nil {
		cur, perr := ParseProcStat(f)
		_ = f.Close()
		if perr == nil {
			if l.prevCPU != nil {
				if p, ok := CPUPercent(*l.prevCPU, cur); ok {
					s.CPUPct = f64(p)
				}
			}
			l.prevCPU = &cur
		} else {
			errs = append(errs, perr)
		}
	} else {
		errs = append(errs, err)
	}

	if f, err := l.Proc.Open("meminfo"); err == nil {
		m, perr := ParseMeminfo(f)
		_ = f.Close()
		if perr == nil {
			used := m.Total - m.Available
			s.MemUsedBytes = u64(used)
			s.MemPct = f64(clampPct(float64(used) / float64(m.Total) * 100))
		} else {
			errs = append(errs, perr)
		}
	} else {
		errs = append(errs, err)
	}

	if f, err := l.Proc.Open("net/dev"); err == nil {
		cur, perr := ParseNetDev(f)
		_ = f.Close()
		if perr == nil {
			if l.prevNet != nil {
				if rx, ok := Rate(l.prevNet.Rx, cur.Rx, elapsed); ok {
					s.NetRxBps = u64(rx)
				}
				if tx, ok := Rate(l.prevNet.Tx, cur.Tx, elapsed); ok {
					s.NetTxBps = u64(tx)
				}
			}
			l.prevNet = &cur
		}
	}

	if f, err := l.Proc.Open("uptime"); err == nil {
		if up, perr := ParseUptime(f); perr == nil {
			s.UptimeS = u64(up)
		}
		_ = f.Close()
	}

	var st syscall.Statfs_t
	if err := l.Statfs(l.DiskPath, &st); err == nil {
		bs := uint64(st.Bsize) //nolint:gosec // block size is positive
		if p, ok := DiskPercent(st.Blocks*bs, st.Bfree*bs, st.Bavail*bs); ok {
			s.DiskPct = f64(p)
		}
	} else {
		errs = append(errs, err)
	}

	l.prevTime = now
	if s.CPUPct == nil && s.MemPct == nil && s.DiskPct == nil && len(errs) > 0 {
		return s, errors.Join(errs...)
	}
	return s, nil
}
