# CloudPulse server agent

A single static Go binary for Linux and Windows (amd64 and arm64). It samples once a minute and
uploads in batches every 5 minutes over outbound HTTPS. It opens no ports, needs no root on Linux,
and keeps at most 24 hours of samples (1,440) in memory while the API is unreachable.

## What it sends

| Field | Linux source | Windows source |
|---|---|---|
| `cpu_pct` | `/proc/stat` delta (idle includes iowait) | `GetSystemTimes` delta |
| `mem_pct`, `mem_used_bytes` | `/proc/meminfo` (`MemTotal - MemAvailable`) | `GlobalMemoryStatusEx` |
| `disk_pct` | `statfs` on one mount (default `/`), computed like `df` | `GetDiskFreeSpaceEx` on one drive (default `C:\`) |
| `net_rx_bps`, `net_tx_bps` | `/proc/net/dev`, all interfaces except `lo`, `veth*`, `docker*`, `br-*` | not collected yet |
| `uptime_s` | `/proc/uptime` | `GetTickCount64` |

Plus hostname, OS, distribution name, architecture, agent version and its own health (buffered
samples, dropped samples, last error). No process lists, no file contents, no command execution.
`cloudpulse-agent once` prints exactly what one sample contains.

## Install

1. In CloudPulse, open **Servers → Register a server**. Copy the token (`cpa_…`); it is shown once.
2. Download the binary for your system from GitHub Releases (tags `agent-v*`) and verify it:
   `sha256sum -c checksums.txt --ignore-missing` (Linux) or `Get-FileHash` (Windows).

### Linux (systemd)

```sh
sudo install -m 755 cloudpulse-agent-v0.4.0-linux-amd64 /usr/local/bin/cloudpulse-agent
sudo useradd --system --no-create-home --shell /usr/sbin/nologin cloudpulse
sudo install -d -m 750 -o root -g cloudpulse /etc/cloudpulse
printf '%s' 'cpa_…' | sudo tee /etc/cloudpulse/token >/dev/null
sudo chown root:cloudpulse /etc/cloudpulse/token && sudo chmod 640 /etc/cloudpulse/token
sudo install -m 644 cloudpulse-agent.service /etc/systemd/system/
sudo sed -i 's|https://api.example.com|https://YOUR-API-HOST|' /etc/systemd/system/cloudpulse-agent.service
sudo systemctl daemon-reload && sudo systemctl enable --now cloudpulse-agent
journalctl -u cloudpulse-agent -f
```

The unit (`services/agent/packaging/cloudpulse-agent.service`) runs as an unprivileged user with
`ProtectSystem=strict`, no capabilities, IPv4/IPv6 sockets only and a 64 MB memory cap.

### Windows (service)

PowerShell as Administrator:

```powershell
New-Item -ItemType Directory -Force "C:\Program Files\CloudPulse" | Out-Null
Copy-Item .\cloudpulse-agent-v0.4.0-windows-amd64.exe "C:\Program Files\CloudPulse\cloudpulse-agent.exe"
New-Item -ItemType Directory -Force C:\ProgramData\CloudPulse | Out-Null
Set-Content -NoNewline C:\ProgramData\CloudPulse\token 'cpa_…'
icacls C:\ProgramData\CloudPulse\token /inheritance:r /grant:r "SYSTEM:R" "Administrators:F"
sc.exe create CloudPulseAgent start= auto binPath= "\"C:\Program Files\CloudPulse\cloudpulse-agent.exe\" run -url https://YOUR-API-HOST -token-file C:\ProgramData\CloudPulse\token"
sc.exe failure CloudPulseAgent reset= 86400 actions= restart/60000
sc.exe start CloudPulseAgent
```

Remove: `sc.exe stop CloudPulseAgent; sc.exe delete CloudPulseAgent`.

## Options

| Flag | Env | Default |
|---|---|---|
| `-url` | `CLOUDPULSE_URL` | required, must be `https://` |
| `-token-file` | `CLOUDPULSE_TOKEN_FILE` | or put the token in `CLOUDPULSE_TOKEN` |
| `-disk` | `CLOUDPULSE_DISK` | `/` or `C:\` |
| `-allow-http` | | off; local development only |
| `-debug` | | logs every upload |

## Behaviour

- **Buffering:** a ring of 1,440 samples (about 300 KB). When full, the oldest sample is dropped and
  counted; the count is shown on the server page.
- **Uploads:** at most 30 samples per request, every 5 minutes (the server can change this with
  `next_upload_after_s`). A backlog drains one batch per minute, which is the server's rate limit.
- **Retries:** network errors and 5xx use exponential backoff with full jitter, 15 s minimum,
  30 min cap. `429` honours `Retry-After`. `422` drops that batch so bad data cannot block the queue.
- **Revocation:** `401` or `403` stops the agent and exits with code 0, so systemd does not restart
  it. Revoking in the dashboard takes effect on the next upload (within 5 minutes).
- **Replays are safe:** the server keys samples on `(agent, ts)`; a resent batch is counted as
  duplicates and stores nothing new.
- **Shutdown:** SIGTERM / service stop triggers one last upload attempt (5 s timeout).

## Alerts

Per server, in the dashboard (admin). Each opens an incident and notifies channels that cover all
monitors (channels limited to specific monitors do not receive server alerts).

| Rule | Default | Evaluated |
|---|---|---|
| CPU | ≥ 90 % average over 10 minutes (at least 2 samples) | on ingest; resolves below threshold − 5 |
| Memory | ≥ 90 % average over 10 minutes | on ingest; resolves below threshold − 5 |
| Disk | ≥ 90 % latest reading | on ingest; resolves below threshold − 2 |
| Offline | no upload for 15 minutes (10 min – 24 h) | every minute by the monitor Worker; resolves on the next upload |

## Resource use

Measured on Linux amd64 (Phase 4, see PROGRESS.md "Measured numbers"). Windows numbers need a
Windows machine and are on Grant's checklist.

## Releasing

Push a tag `agent-vX.Y.Z`. The `Agent release` workflow tests, builds four binaries with
`-trimpath`, writes `checksums.txt` and publishes a GitHub Release. No signing key is used
(code signing costs money); users verify the SHA-256 instead.
