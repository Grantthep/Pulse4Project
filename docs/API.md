# CloudPulse REST API contract (v1)

Status: proposed. The machine-readable OpenAPI 3.1 document will be generated from Zod schemas (`@hono/zod-openapi`) and served at `GET /v1/openapi.json`; this file is the human contract it must match.

Base URL: `https://cloudpulse-api.<account>.workers.dev/v1` (local: `http://localhost:8787/v1`).

## 1. Conventions

- JSON only, UTF-8. Request bodies ≤ 64 KiB (agent ingest ≤ 256 KiB, gzip accepted).
- Auth schemes:
  - `Authorization: Bearer <Supabase access token>` — users.
  - `Authorization: Agent cpa_<prefix>_<secret>` — server agents.
  - `Authorization: ApiKey cpk_<prefix>_<secret>` — org API keys (Phase 5, scoped).
  - Heartbeat and public status routes are unauthenticated and rate-limited.
- Tenancy in the path: `/v1/orgs/{orgId}/...`. The server checks membership and role; RLS enforces it again.
- Timestamps ISO 8601 UTC (`2026-12-10T09:00:00Z`).
- Pagination: cursor-based. `?limit=50&cursor=<opaque>`; response `{ "data": [...], "next_cursor": "..." | null }`. Max `limit` 100.
- Errors: RFC 9457 `application/problem+json`:
  ```json
  { "type": "https://cloudpulse.pages.dev/errors/limit-exceeded", "title": "Monitor limit reached",
    "status": 409, "code": "LIMIT_MONITORS", "detail": "Your plan allows 5 monitors.", "request_id": "01J…" }
  ```
- Every response carries `X-Request-Id`. Rate-limited responses: `429` with `Retry-After`.
- Idempotency: `POST` creation routes accept `Idempotency-Key` (stored 24 h).
- Degraded mode: responses include `X-CloudPulse-Degraded: requests|queries|storage` when active.

Role column: minimum role needed (`viewer` < `member` < `admin` < `owner`).

## 2. System

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/healthz` | none | Liveness: Worker responds. |
| GET | `/readyz` | none | Readiness: database reachable (`select 1`), returns degraded flags. Cached 30 s per isolate. |
| GET | `/v1/openapi.json` | none | OpenAPI document. |
| GET | `/v1/meta/limits` | Bearer | Global beta limits and current usage of the caller's org. |

## 3. Account and organizations

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/v1/me` | any | Profile and memberships. |
| PATCH | `/v1/me` | any | Display name, time zone. |
| POST | `/v1/orgs` | any | Create org (creator becomes owner). Body `{ name, slug }`. |
| GET | `/v1/orgs/{orgId}` | viewer | Org details, plan, entitlements. |
| PATCH | `/v1/orgs/{orgId}` | admin | Rename. |
| DELETE | `/v1/orgs/{orgId}` | owner | Delete org (requires `confirm` = slug). |
| GET | `/v1/orgs/{orgId}/members` | viewer | List members. |
| PATCH | `/v1/orgs/{orgId}/members/{userId}` | admin | Change role (owners only by owner; last owner protected). |
| DELETE | `/v1/orgs/{orgId}/members/{userId}` | admin / self | Remove member or leave. |
| POST | `/v1/orgs/{orgId}/invitations` | admin | Create invite `{ email, role }` → returns one-time link (shown once). |
| GET | `/v1/orgs/{orgId}/invitations` | admin | List pending. |
| DELETE | `/v1/orgs/{orgId}/invitations/{id}` | admin | Revoke. |
| POST | `/v1/invitations/accept` | any | `{ token }` → membership. |
| GET | `/v1/orgs/{orgId}/audit-logs` | admin | Paginated, filter by `action`, `actor`, `from`, `to`. |

Sign-up, sign-in, OAuth, email verification and password reset are Supabase Auth endpoints called by the browser SDK, not this API.

## 4. Domains

Implemented in Phase 2 (`services/api/src/routes/domains.ts`).

| Method | Path | Role | Description |
|---|---|---|---|
| POST | `/v1/orgs/{orgId}/domains` | admin | `{ domain, method: "dns_txt" \| "http_file" }` → domain with `token` and `instructions`. Max 10 per org. Reserved/internal names and IPs → `URL_POLICY`. Duplicate → `DOMAIN_TAKEN`. |
| GET | `/v1/orgs/{orgId}/domains` | viewer | List with status, last error and how many monitors use each domain. |
| POST | `/v1/orgs/{orgId}/domains/{id}/verify` | admin | Runs the check now (sensitive rate limit: 10/min per user). A failed re-check does not revoke an already verified domain. |
| DELETE | `/v1/orgs/{orgId}/domains/{id}` | admin | Remove. Refused with `CONFLICT` while monitors use it. |

Verification:
- `dns_txt`: TXT record `_cloudpulse-challenge.<domain>` = token, looked up over DNS-over-HTTPS (`cloudflare-dns.com`). Covers the domain and all subdomains.
- `http_file`: `https://<host>/.well-known/cloudpulse-verification.txt` returns the token with HTTP 200, no redirects, ≤ 1 KiB. Covers exactly that host.

## 5. Monitors and results

Implemented in Phase 2 (`services/api/src/routes/monitors.ts`, `heartbeat.ts`).

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/v1/orgs/{orgId}/monitors` | viewer | List with current state, last check and `uptime_24h`. |
| POST | `/v1/orgs/{orgId}/monitors` | member | Create. Validates the URL policy, verified domain, plan limit and global cap. Returns `{ monitor, heartbeat_token }` (token only for heartbeats, shown once). |
| GET | `/v1/orgs/{orgId}/monitors/{id}` | viewer | `{ monitor, stats }` with uptime 24h/7d, average and p95 response time over 24h. |
| PATCH | `/v1/orgs/{orgId}/monitors/{id}` | member | Partial update. A new URL is re-validated and must stay on a verified domain. |
| POST | `/v1/orgs/{orgId}/monitors/{id}/pause` | member | Pause (stops checks). |
| POST | `/v1/orgs/{orgId}/monitors/{id}/resume` | member | Resume (re-checks the domain and the caps). |
| DELETE | `/v1/orgs/{orgId}/monitors/{id}` | admin | Delete with its results. |
| GET | `/v1/orgs/{orgId}/monitors/{id}/results` | viewer | Raw results, newest first. `limit` ≤ 200, `before` (ISO time cursor from `next_before`), `failures_only=true`. |
| GET | `/v1/orgs/{orgId}/monitors/{id}/series` | viewer | Chart buckets: `range=24h` (15-minute buckets) or `7d` (1-hour buckets): checks, failures, avg and max response time. |
| POST | `/v1/orgs/{orgId}/monitors/{id}/rotate-token` | member | New heartbeat token (shown once); the old one stops working. |
| GET \| POST | `/heartbeat/{token}` | none | Heartbeat ping (outside `/v1`, no CORS, no auth: the token is the secret). `200 ok`; a repeat ping within 4 minutes also returns `200` but is not stored again. Unknown or paused → `404`. Rate limited per client IP. |

Create monitor body (HTTP or keyword):
```json
{
  "name": "Marketing site",
  "type": "keyword",
  "url": "https://www.example.com/health",
  "method": "GET",
  "keyword": "All systems go",
  "keyword_mode": "present",
  "expected_status_min": 200,
  "expected_status_max": 399,
  "interval_s": 300,
  "timeout_ms": 10000,
  "failure_threshold": 2,
  "recovery_threshold": 2,
  "latency_threshold_ms": 2000
}
```
Heartbeat body: `{ "name": "Nightly backup", "type": "heartbeat", "interval_s": 3600 }`.

Errors: `URL_POLICY` (422, with the reason), `DOMAIN_NOT_VERIFIED` (409), `LIMIT_MONITORS` (409), `GLOBAL_CAPACITY` (503), `VALIDATION` (422, e.g. interval below 5 minutes).

Not in Phase 2: custom request headers and notification `channel_ids` (Phase 3), hourly rollups endpoint (Phase 3, with retention).

`error_category` values in results: 0 none, 1 timeout, 2 DNS, 3 TLS, 4 connect, 5 HTTP status, 6 keyword, 7 redirect left the verified domain, 8 too many redirects, 9 body over 64 KiB, 10 internal (not counted as downtime for alerting), 11 heartbeat missed, 12 URL policy, 13 domain no longer verified.

## 6. Dashboard

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/v1/orgs/{orgId}/dashboard` | viewer | Counts by state, uptime % and average response over 24h, the 10 most recent failed checks (7 days), plan usage. Implemented in Phase 2. |
| GET | `/v1/orgs/{orgId}/activity` | viewer | Recent events (incidents, state changes, deliveries). Phase 3. |

## 7. Incidents

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/v1/orgs/{orgId}/incidents` | viewer | Filter `status`, `monitor_id`, `from`, `to`. |
| POST | `/v1/orgs/{orgId}/incidents` | member | Manual incident. |
| GET | `/v1/orgs/{orgId}/incidents/{id}` | viewer | With timeline. |
| PATCH | `/v1/orgs/{orgId}/incidents/{id}` | member | Title, severity, status, assignee. |
| POST | `/v1/orgs/{orgId}/incidents/{id}/acknowledge` | member | Acknowledge. |
| POST | `/v1/orgs/{orgId}/incidents/{id}/events` | member | Note or public update `{ body, public }`. |
| PUT | `/v1/orgs/{orgId}/incidents/{id}/postmortem` | member | Markdown postmortem (sanitised on render). |

## 8. Notifications

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/v1/orgs/{orgId}/channels` | viewer | List (secrets masked). |
| POST | `/v1/orgs/{orgId}/channels` | admin | Discord `{ type: "discord", name, webhook_url }`; Telegram `{ type: "telegram", name }` → link code. |
| POST | `/v1/orgs/{orgId}/channels/{id}/test` | admin | Send a test message (rate-limited). |
| PATCH / DELETE | `/v1/orgs/{orgId}/channels/{id}` | admin | Update / delete. |
| GET / POST | `/v1/orgs/{orgId}/rules` | viewer / admin | Rules: `monitor_down`, `monitor_up`, `latency_high`, `cpu_high`, `memory_high`, `disk_low`, `agent_offline`. |
| PATCH / DELETE | `/v1/orgs/{orgId}/rules/{id}` | admin | |
| GET | `/v1/orgs/{orgId}/deliveries` | admin | Delivery history with status and sanitized error. |
| POST | `/v1/telegram/webhook` | Telegram secret header | Receives `/start <code>` to link a chat. Verifies `X-Telegram-Bot-Api-Secret-Token`. |

## 9. Agents

| Method | Path | Role / Auth | Description |
|---|---|---|---|
| GET | `/v1/orgs/{orgId}/agents` | viewer | List with last seen and latest sample. |
| POST | `/v1/orgs/{orgId}/agents` | admin | Register → token shown once. |
| POST | `/v1/orgs/{orgId}/agents/{id}/revoke` | admin | Revoke token. |
| DELETE | `/v1/orgs/{orgId}/agents/{id}` | admin | Delete agent and metrics. |
| GET | `/v1/orgs/{orgId}/agents/{id}/metrics` | viewer | Raw ≤ 7 days or hourly ≤ 30 days. |
| POST | `/v1/agent/metrics` | Agent token | Batch ingest. |

Agent batch:
```json
{
  "agent": { "version": "0.1.0", "hostname": "web-01", "os": "linux", "platform": "ubuntu 24.04", "arch": "amd64",
             "health": { "buffered": 0, "dropped": 0, "last_error": null } },
  "samples": [
    { "ts": "2026-12-10T09:00:00Z", "cpu_pct": 12.5, "mem_pct": 41.2, "mem_used_bytes": 1717986918,
      "disk_pct": 63.0, "net_rx_bps": 10240, "net_tx_bps": 4096, "uptime_s": 86400 }
  ]
}
```
Response `202 { "accepted": 5, "duplicates": 0, "next_upload_after_s": 300 }`. The server can raise `next_upload_after_s` in degraded mode.

## 10. Status pages and maintenance

| Method | Path | Role | Description |
|---|---|---|---|
| GET / POST | `/v1/orgs/{orgId}/status-pages` | viewer / admin | List / create `{ slug, title, accent_color }`. |
| PATCH / DELETE | `/v1/orgs/{orgId}/status-pages/{id}` | admin | Update, publish/unpublish, delete. |
| PUT | `/v1/orgs/{orgId}/status-pages/{id}/components` | admin | Replace the explicit list of monitors with display names. |
| GET / POST | `/v1/orgs/{orgId}/maintenance` | viewer / member | Windows. |
| PATCH / DELETE | `/v1/orgs/{orgId}/maintenance/{id}` | member | |
| GET | `/v1/public/status/{slug}` | none | Public payload: overall status, components (display name + state + 90-day daily uptime from rollups within retention), public incident updates, upcoming maintenance. No URLs, headers or internal IDs. |

## 11. Usage and plans

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/v1/orgs/{orgId}/usage` | viewer | Monitors, agents, checks this month, notifications sent vs. limits. |
| GET | `/v1/plans` | none | Plan definitions (Free/Pro/Business as design targets; only "Beta" is assignable, no payments). |

## 12. Admin (operator only)

`/v1/admin/*` restricted to users listed in `system_settings.operators`: global settings and caps, degraded mode, kill switch, blocked domains, `needs_attention` monitors, quota snapshots. Audited.
