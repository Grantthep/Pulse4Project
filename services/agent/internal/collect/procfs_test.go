package collect

import (
	"strings"
	"testing"
)

func TestParseProcStatAndCPUPercent(t *testing.T) {
	a, err := ParseProcStat(strings.NewReader("cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 2 3 4\n"))
	if err != nil {
		t.Fatal(err)
	}
	if a.Total != 1000 || a.Idle != 800 {
		t.Fatalf("got %+v", a)
	}
	b, _ := ParseProcStat(strings.NewReader("cpu  200 0 200 1300 200 0 0 0 0 0\n"))
	p, ok := CPUPercent(a, b)
	if !ok || p != 22.2 { // busy 200 of 900 jiffies
		t.Fatalf("cpu = %v %v, want 22.2", p, ok)
	}
	if _, ok := CPUPercent(b, b); ok {
		t.Fatal("no movement must not produce a reading")
	}
	if _, err := ParseProcStat(strings.NewReader("intr 1 2 3\n")); err == nil {
		t.Fatal("missing cpu line must fail")
	}
}

func TestParseMeminfo(t *testing.T) {
	m, err := ParseMeminfo(strings.NewReader("MemTotal:       8000 kB\nMemFree:  1000 kB\nMemAvailable:   2000 kB\n"))
	if err != nil || m.Total != 8000*1024 || m.Available != 2000*1024 {
		t.Fatalf("got %+v %v", m, err)
	}
	old, _ := ParseMeminfo(strings.NewReader("MemTotal: 100 kB\nMemFree: 10 kB\nBuffers: 5 kB\nCached: 20 kB\n"))
	if old.Available != 35*1024 {
		t.Fatalf("fallback available = %d", old.Available)
	}
	if _, err := ParseMeminfo(strings.NewReader("garbage")); err == nil {
		t.Fatal("expected error")
	}
}

func TestParseNetDevSkipsLoopbackAndBridges(t *testing.T) {
	const dev = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9999 1 0 0 0 0 0 0 9999 1 0 0 0 0 0 0
  eth0: 1000 10 0 0 0 0 0 0 500 5 0 0 0 0 0 0
 wlan0: 200 2 0 0 0 0 0 0 100 1 0 0 0 0 0 0
docker0: 7777 1 0 0 0 0 0 0 7777 1 0 0 0 0 0 0
`
	n, err := ParseNetDev(strings.NewReader(dev))
	if err != nil || n.Rx != 1200 || n.Tx != 600 {
		t.Fatalf("got %+v %v", n, err)
	}
	if r, ok := Rate(1000, 7000, 60); !ok || r != 100 {
		t.Fatalf("rate = %d", r)
	}
	if _, ok := Rate(7000, 10, 60); ok {
		t.Fatal("counter reset must be skipped")
	}
}

func TestUptimeAndDisk(t *testing.T) {
	up, err := ParseUptime(strings.NewReader("12345.67 99999.00\n"))
	if err != nil || up != 12345 {
		t.Fatalf("uptime %d %v", up, err)
	}
	// df: 100 blocks, 40 free, 30 available to users -> used 60 / (60 + 30) = 66.7%
	p, ok := DiskPercent(100, 40, 30)
	if !ok || p != 66.7 {
		t.Fatalf("disk = %v", p)
	}
	if _, ok := DiskPercent(0, 0, 0); ok {
		t.Fatal("empty fs must not produce a reading")
	}
	if clampPct(100.04) != 100 || clampPct(-1) != 0 {
		t.Fatal("clamp")
	}
}
