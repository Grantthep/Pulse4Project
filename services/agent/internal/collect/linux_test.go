//go:build linux

package collect

import (
	"syscall"
	"testing"
	"testing/fstest"
	"time"
)

func fakeProc(stat, net string) fstest.MapFS {
	return fstest.MapFS{
		"stat":    {Data: []byte(stat)},
		"meminfo": {Data: []byte("MemTotal: 1000 kB\nMemAvailable: 250 kB\n")},
		"net/dev": {Data: []byte(net)},
		"uptime":  {Data: []byte("100.5 1.0\n")},
	}
}

func TestLinuxCollectorWithFakes(t *testing.T) {
	l := &Linux{
		Proc:     fakeProc("cpu 10 0 10 80 0 0 0 0\n", "eth0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n"),
		DiskPath: "/",
		Statfs: func(_ string, st *syscall.Statfs_t) error {
			st.Bsize, st.Blocks, st.Bfree, st.Bavail = 4096, 100, 50, 50
			return nil
		},
	}
	t0 := time.Unix(1_800_000_000, 0)
	first, err := l.Collect(t0)
	if err != nil {
		t.Fatal(err)
	}
	if first.CPUPct != nil || first.NetRxBps != nil {
		t.Fatal("first sample cannot have rates")
	}
	if *first.MemPct != 75 || *first.DiskPct != 50 || *first.UptimeS != 100 {
		t.Fatalf("first = mem %v disk %v up %v", *first.MemPct, *first.DiskPct, *first.UptimeS)
	}
	l.Proc = fakeProc("cpu 40 0 40 120 0 0 0 0\n", "eth0: 6000 0 0 0 0 0 0 0 3000 0 0 0 0 0 0 0\n")
	second, err := l.Collect(t0.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if *second.CPUPct != 60 || *second.NetRxBps != 100 || *second.NetTxBps != 50 {
		t.Fatalf("second = cpu %v rx %v tx %v", *second.CPUPct, *second.NetRxBps, *second.NetTxBps)
	}
}

func TestLinuxCollectorReportsTotalFailure(t *testing.T) {
	l := &Linux{Proc: fstest.MapFS{}, Statfs: func(string, *syscall.Statfs_t) error { return syscall.ENOENT }}
	if _, err := l.Collect(time.Now()); err == nil {
		t.Fatal("expected an error when nothing can be read")
	}
}
