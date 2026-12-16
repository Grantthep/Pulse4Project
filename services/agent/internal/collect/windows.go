//go:build windows

package collect

import (
	"errors"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	kernel32                 = windows.NewLazySystemDLL("kernel32.dll")
	procGetSystemTimes       = kernel32.NewProc("GetSystemTimes")
	procGlobalMemoryStatusEx = kernel32.NewProc("GlobalMemoryStatusEx")
	procGetTickCount64       = kernel32.NewProc("GetTickCount64")
)

type memoryStatusEx struct {
	Length               uint32
	MemoryLoad           uint32
	TotalPhys            uint64
	AvailPhys            uint64
	TotalPageFile        uint64
	AvailPageFile        uint64
	TotalVirtual         uint64
	AvailVirtual         uint64
	AvailExtendedVirtual uint64
}

// Windows reads CPU, memory, disk and uptime from kernel32. Network rates are not collected yet.
type Windows struct {
	DiskPath string
	prevCPU  *CPUTimes
}

// New returns the collector for this platform.
func New(diskPath string) Collector {
	if diskPath == "" {
		diskPath = `C:\`
	}
	return &Windows{DiskPath: diskPath}
}

func ft(f windows.Filetime) uint64 { return uint64(f.HighDateTime)<<32 | uint64(f.LowDateTime) }

func (w *Windows) Collect(now time.Time) (Sample, error) {
	s := Sample{TS: now.UTC().Truncate(time.Second)}
	var errs []error

	var idle, kernel, user windows.Filetime
	if r, _, err := procGetSystemTimes.Call(uintptr(unsafe.Pointer(&idle)), uintptr(unsafe.Pointer(&kernel)), uintptr(unsafe.Pointer(&user))); r != 0 {
		// Kernel time includes idle time.
		cur := CPUTimes{Idle: ft(idle), Total: ft(kernel) + ft(user)}
		if w.prevCPU != nil {
			if p, ok := CPUPercent(*w.prevCPU, cur); ok {
				s.CPUPct = f64(p)
			}
		}
		w.prevCPU = &cur
	} else {
		errs = append(errs, err)
	}

	m := memoryStatusEx{Length: uint32(unsafe.Sizeof(memoryStatusEx{}))}
	if r, _, err := procGlobalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&m))); r != 0 && m.TotalPhys > 0 {
		used := m.TotalPhys - m.AvailPhys
		s.MemUsedBytes = u64(used)
		s.MemPct = f64(clampPct(float64(used) / float64(m.TotalPhys) * 100))
	} else {
		errs = append(errs, err)
	}

	var freeToCaller, total, free uint64
	if p, err := windows.UTF16PtrFromString(w.DiskPath); err == nil {
		if err := windows.GetDiskFreeSpaceEx(p, &freeToCaller, &total, &free); err == nil {
			if pct, ok := DiskPercent(total, free, freeToCaller); ok {
				s.DiskPct = f64(pct)
			}
		} else {
			errs = append(errs, err)
		}
	}

	if r, _, _ := procGetTickCount64.Call(); r != 0 {
		s.UptimeS = u64(uint64(r) / 1000)
	}

	if s.CPUPct == nil && s.MemPct == nil && s.DiskPct == nil && len(errs) > 0 {
		return s, errors.Join(errs...)
	}
	return s, nil
}
