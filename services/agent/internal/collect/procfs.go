package collect

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
)

// CPUTimes are the aggregate jiffies from the first line of /proc/stat.
type CPUTimes struct{ Idle, Total uint64 }

// ParseProcStat reads the "cpu " line. Idle includes iowait, as top does.
func ParseProcStat(r io.Reader) (CPUTimes, error) {
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 5 || f[0] != "cpu" {
			continue
		}
		var t CPUTimes
		for i, s := range f[1:] {
			v, err := strconv.ParseUint(s, 10, 64)
			if err != nil {
				return CPUTimes{}, fmt.Errorf("proc/stat: %w", err)
			}
			// user nice system idle iowait irq softirq steal guest guest_nice
			if i >= 8 { // guest time is already counted in user/nice
				break
			}
			t.Total += v
			if i == 3 || i == 4 {
				t.Idle += v
			}
		}
		return t, nil
	}
	return CPUTimes{}, errors.New("proc/stat: no cpu line")
}

// CPUPercent is the busy share between two readings, or false when the counters did not move.
func CPUPercent(prev, cur CPUTimes) (float64, bool) {
	if cur.Total <= prev.Total || cur.Idle < prev.Idle {
		return 0, false
	}
	total := float64(cur.Total - prev.Total)
	idle := float64(cur.Idle - prev.Idle)
	return clampPct((total - idle) / total * 100), true
}

// MemInfo holds the fields of /proc/meminfo that we need, in bytes.
type MemInfo struct{ Total, Available uint64 }

// ParseMeminfo reads MemTotal and MemAvailable (falls back to Free+Buffers+Cached on old kernels).
func ParseMeminfo(r io.Reader) (MemInfo, error) {
	vals := map[string]uint64{}
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		k, rest, ok := strings.Cut(sc.Text(), ":")
		if !ok {
			continue
		}
		f := strings.Fields(rest)
		if len(f) == 0 {
			continue
		}
		v, err := strconv.ParseUint(f[0], 10, 64)
		if err != nil {
			continue
		}
		if len(f) > 1 && f[1] == "kB" {
			v *= 1024
		}
		vals[k] = v
	}
	m := MemInfo{Total: vals["MemTotal"]}
	if m.Total == 0 {
		return MemInfo{}, errors.New("meminfo: no MemTotal")
	}
	if a, ok := vals["MemAvailable"]; ok {
		m.Available = a
	} else {
		m.Available = vals["MemFree"] + vals["Buffers"] + vals["Cached"]
	}
	if m.Available > m.Total {
		m.Available = m.Total
	}
	return m, nil
}

// NetCounters are cumulative bytes over all non-loopback interfaces.
type NetCounters struct{ Rx, Tx uint64 }

// ParseNetDev sums /proc/net/dev, skipping loopback and common virtual bridges.
func ParseNetDev(r io.Reader) (NetCounters, error) {
	var n NetCounters
	sc := bufio.NewScanner(r)
	seen := false
	for sc.Scan() {
		name, rest, ok := strings.Cut(sc.Text(), ":")
		if !ok {
			continue
		}
		name = strings.TrimSpace(name)
		if name == "lo" || strings.HasPrefix(name, "veth") || strings.HasPrefix(name, "docker") || strings.HasPrefix(name, "br-") {
			continue
		}
		f := strings.Fields(rest)
		if len(f) < 9 {
			continue
		}
		rx, err1 := strconv.ParseUint(f[0], 10, 64)
		tx, err2 := strconv.ParseUint(f[8], 10, 64)
		if err1 != nil || err2 != nil {
			continue
		}
		n.Rx += rx
		n.Tx += tx
		seen = true
	}
	if !seen {
		return NetCounters{}, errors.New("net/dev: no interfaces")
	}
	return n, nil
}

// Rate turns two cumulative counters into bytes per second. A counter reset yields false.
func Rate(prev, cur uint64, seconds float64) (uint64, bool) {
	if cur < prev || seconds <= 0 {
		return 0, false
	}
	return uint64(float64(cur-prev)/seconds + 0.5), true
}

// ParseUptime reads the first number of /proc/uptime (seconds since boot).
func ParseUptime(r io.Reader) (uint64, error) {
	b, err := io.ReadAll(io.LimitReader(r, 256))
	if err != nil {
		return 0, err
	}
	f := strings.Fields(string(b))
	if len(f) == 0 {
		return 0, errors.New("uptime: empty")
	}
	v, err := strconv.ParseFloat(f[0], 64)
	if err != nil {
		return 0, fmt.Errorf("uptime: %w", err)
	}
	return uint64(v), nil
}

// DiskPercent is the used share the way df reports it (used / (used + available to users)).
func DiskPercent(total, free, avail uint64) (float64, bool) {
	used := total - free
	if total == 0 || free > total || used+avail == 0 {
		return 0, false
	}
	return clampPct(float64(used) / float64(used+avail) * 100), true
}
