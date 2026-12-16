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

Implemented in Phase 3 (`services/api/src/routes/incidents.ts`).

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/v1/orgs/{orgId}/incidents` | viewer | Open first, newest first. Filters `status=open\|resolved`, `monitor_id`, `limit` ≤ 200. |
| POST | `/v1/orgs/{orgId}/incidents` | member | Manual incident `{ title, severity, monitor_id?, body? }`. `CONFLICT` if the monitor already has an open incident. |
| GET | `/v1/orgs/{orgId}/incidents/{id}` | viewer | `{ incident, events }` (timeline). |
| PATCH | `/v1/orgs/{orgId}/incidents/{id}` | member | Any of `title`, `severity`, `status`, `assignee_id` (must be a member, `null` to clear). Resolving sends the resolved alert. |
| POST | `/v1/orgs/{orgId}/incidents/{id}/acknowledge` | member | Acknowledge (idempotent). |
| POST | `/v1/orgs/{orgId}/incidents/{id}/events` | member | Note `{ body, public }`. Public notes are the only ones a status page will show (Phase 5). |
| PUT | `/v1/orgs/{orgId}/incidents/{id}/postmortem` | member | Postmortem text. Always rendered as plain text, never as HTML. |

Automatic incidents open when a monitor turns `down` and resolve when it recovers. A partial unique index allows at most one open incident per monitor. Internal errors (`error_category` 10) never change a monitor's state.

## 8. Notifications

Implemented in Phase 3 (`services/api/src/routes/channels.ts`, `telegram.ts`). All channel endpoints are admin-only.

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/v1/orgs/{orgId}/channels` | admin | List. Secrets are never returned; Discord shows a 4-character hint. |
| POST | `/v1/orgs/{orgId}/channels` | admin | Discord `{ type: "discord", name, webhook_url, notify_on?, monitor_ids? }` (URL encrypted with AES-GCM before it reaches the database); Telegram `{ type: "telegram", name, … }` → `telegram_link { code, command, deep_link }`, valid 30 minutes. Max 10 per org. |
| PATCH | `/v1/orgs/{orgId}/channels/{id}` | admin | `name`, `enabled`, `notify_on` (`incident_opened`, `incident_resolved`), `monitor_ids` (`null` = all), `webhook_url`. |
| DELETE | `/v1/orgs/{orgId}/channels/{id}` | admin | Delete. |
| POST | `/v1/orgs/{orgId}/channels/{id}/test` | admin | Queue a test message (one per minute). `202`. |
| POST | `/v1/orgs/{orgId}/channels/{id}/link-code` | admin | New Telegram link code. |
| GET | `/v1/orgs/{orgId}/deliveries` | admin | Delivery history (30 days) with status, attempts and a sanitized error. |
| POST | `/telegram/webhook` | Telegram secret header | Handles `/start <code>` to link a chat. Checks `X-Telegram-Bot-Api-Secret-Token` against `TELEGRAM_WEBHOOK_SECRET`. |

Delivery rules: outbox rows with a unique `dedupe_key`; 15-minute cooldown for repeat opening alerts per monitor and channel; up to 4 sends per cron minute; retries after 1, 5, 15 and 60 minutes (or the provider's `retry_after` if longer), giving up after 5 attempts; Discord 401/404 and Telegram 400/403 disable the channel with a reason shown in the UI.

Deferred: latency, CPU, memory, disk and agent-offline alert rules (Phase 4 with the agent); in-app activity feed.

## 9. Agents

| Method | Path | Role / Auth | Description |
|---|---|---|---|
| GET | `/v1/orgs/{orgId}/agents` | viewer | List with status (`online`, `offline`, `never_seen`, `revoked`), last sample, open incident count. |
| POST | `/v1/orgs/{orgId}/agents` | admin | `{ "name" }` → `201 { "agent", "token" }`. The token is shown once; only its SHA-256 is stored. `409 LIMIT_AGENTS` past the plan limit (beta: 1). |
| GET | `/v1/orgs/{orgId}/agents/{id}` | viewer | One agent. |
| PATCH | `/v1/orgs/{orgId}/agents/{id}` | admin | `name`, `cpu_alert_pct`, `mem_alert_pct`, `disk_alert_pct` (10–100 or null = off), `offline_after_s` (600–86400 or null). |
| POST | `/v1/orgs/{orgId}/agents/{id}/revoke` | admin | `204`. Ingest answers `403` from then on; open agent incidents resolve. |
| DELETE | `/v1/orgs/{orgId}/agents/{id}` | admin | `204`. Deletes metrics; incidents stay (resolved). |
| GET | `/v1/orgs/{orgId}/agents/{id}/metrics?range=24h\|7d\|30d` | viewer | Buckets of `{ t, cpu_avg, cpu_max, mem_avg, disk_max, net_rx_avg, net_tx_avg }`: 15 min (24h) and 1 h (7d) from raw samples, 1 day (30d) from hourly rollups. |
| POST | `/agent/metrics` | `Authorization: Agent cpa_<prefix>_<secret>` | Batch ingest (outside `/v1`, no user session). |

Agent batch (≤ 30 samples, body ≤ 64 KB, samples older than 24 h or more than 5 min in the future are ignored):
```json
{
  "agent": { "version": "0.4.0", "hostname": "web-01", "os": "linux", "platform": "Ubuntu 24.04", "arch": "amd64",
             "health": { "buffered": 0, "dropped": 0, "last_error": null } },
  "samples": [
    { "ts": "2026-12-10T09:00:00Z", "cpu_pct": 12.5, "mem_pct": 41.2, "mem_used_bytes": 1717986918,
      "disk_pct": 63.0, "net_rx_bps": 10240, "net_tx_bps": 4096, "uptime_s": 86400 }
  ]
}
```
Responses:

| Status | Meaning | Agent action |
|---|---|---|
| `202 { "accepted", "duplicates", "next_upload_after_s" }` | Stored; replays count as duplicates. | Next upload after the given delay. |
| `401 UNAUTHENTICATED` | Unknown token (same answer for an unknown prefix and a wrong secret). | Stop. |
| `403 FORBIDDEN` | Token revoked. | Stop. |
| `422 VALIDATION` | Batch too large or values out of range. | Drop the batch. |
| `429 RATE_LIMITED` + `Retry-After` | More than one upload per ~minute per agent, or per-IP limit. | Wait. |

## 10. Status pages and maintenance

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/v1/orgs/{orgId}/status-pages` | viewer | Pages with their components (monitor id, public display name, internal name). |
| POST | `/v1/orgs/{orgId}/status-pages` | admin | `{ slug, title, description?, accent_color?, show_uptime? }`. Starts unpublished. `409 LIMIT_STATUS_PAGES` (beta: 1), `409 SLUG_TAKEN`, `403` if the plan has no status pages. |
| PATCH | `/v1/orgs/{orgId}/status-pages/{id}` | admin | Any of the fields above plus `published`. Publishing is audited. |
| PUT | `/v1/orgs/{orgId}/status-pages/{id}/components` | admin | `{ components: [{ monitor_id, display_name }] }` in display order; replaces the list (≤ 50). Only monitors of the org. |
| DELETE | `/v1/orgs/{orgId}/status-pages/{id}` | admin | |
| GET | `/v1/orgs/{orgId}/maintenance` | viewer | Upcoming, active and last-30-day windows with `active` flag and `monitor_ids`. |
| POST | `/v1/orgs/{orgId}/maintenance` | member | `{ title, description?, starts_at, ends_at, public?, monitor_ids? }`; ≤ 7 days, must end in the future, ≤ 20 upcoming. |
| PATCH / DELETE | `/v1/orgs/{orgId}/maintenance/{id}` | member | |
| GET | `/v1/public/status/{slug}` | none | Public payload (below). `Cache-Control: public, max-age=30`. 404 for unknown or unpublished pages. |

While a window is active, its monitors are still checked and their state is tracked, but no automatic incident opens and no alert is sent. The public page shows them as `maintenance`.

Public payload (`PublicStatus` in `packages/shared`):
```json
{
  "title": "Acme status", "description": null, "accent_color": "#2563eb",
  "status": "operational | degraded | major_outage | maintenance | unknown",
  "components": [{ "name": "Payments", "state": "up | degraded | down | maintenance | unknown",
                   "uptime_30d": 99.98, "days": [{ "date": "2026-12-17", "uptime": 100 }] }],
  "incidents": [{ "title": "Payments: ongoing incident", "status": "investigating", "started_at": "…", "resolved_at": null,
                  "updates": [{ "body": "We are investigating.", "at": "…" }] }],
  "maintenance": [{ "title": "Database upgrade", "description": null, "starts_at": "…", "ends_at": "…", "components": ["Payments"] }],
  "generated_at": "…"
}
```
Privacy rules (enforced in `app.get_public_status`, tested in pgTAP `08_saas.sql`, API `saas.test.ts` and Playwright `status-page.spec.ts`): only published pages; only selected monitors, under their display name; incidents only when they have a public update, titled from the display name; only public updates; only public maintenance on selected monitors. Never: URLs, hosts, internal monitor names, incident causes, status codes, response times, error text, ids, emails. `uptime_30d`/`days` are omitted when `show_uptime` is off.

The API keeps each payload in isolate memory for 30 s; if the database fails it serves a copy up to 10 minutes old with `X-Status-Stale: 1`, otherwise 500.

## 11. Usage, plans and API keys

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/v1/orgs/{orgId}/usage` | viewer | `{ plan_id, period_start, items: [{ key, used, limit }], activity: { checks_this_month, notifications_sent_this_month, agent_samples_today } }`. Items: monitors, agents, members, status_pages, api_keys. |
| GET | `/v1/plans` | none | Plan definitions. Only Beta is assignable; there are no payments (billing provider `none`). |
| GET | `/v1/orgs/{orgId}/api-keys` | admin | Keys without secrets: name, prefix, scopes, expiry, revoked, last used (to the minute), creator. |
| POST | `/v1/orgs/{orgId}/api-keys` | admin | `{ name, scopes: ["read"] \| ["read","write"], expires_in_days?: 1–365 \| null }` → `201 { api_key, token }`, token shown once. `409 LIMIT_API_KEYS` (beta: 3 active). |
| POST | `/v1/orgs/{orgId}/api-keys/{id}/revoke` | admin | Effective on the next request. |

Using a key: `Authorization: ApiKey cpk_<prefix>_<secret>`. A key:
- works only on `/v1/orgs/{its org}/…` (anything else is `403`);
- acts as the admin who created it and stops working if that person leaves the org;
- is capped at **viewer** (`read`) or **member** (`write`) both in the API and in the database (`cp_max_role` claim read by `private.require_role`), so it can never manage keys, members, channels, servers or status pages;
- with only `read`, any non-GET request is `403`;
- unknown, wrong, expired and revoked keys all get the same `401`.

## 11a. Reports

`GET /v1/orgs/{org}/reports/monthly?month=YYYY-MM[&format=csv]` (viewer). UTC calendar month. Per monitor: `checks`, `failures`, `uptime_pct` (null with no checks), `avg_ms` and `max_ms` (successful checks), `incidents` started in the month and `downtime_minutes` (automatic incident time clipped to the month). `complete` is false while the month is running. Future months return `422`. With `format=csv` the body is `text/csv` with a `Content-Disposition` filename `cloudpulse-uptime-YYYY-MM.csv`; cells that could be read as spreadsheet formulas are prefixed with `'`. Data comes from daily rollups (kept 400 days), hourly rollups and raw results not yet rolled up, so the current day is included.

## 12. Admin (operator only)

`/v1/admin/*` restricted to users listed in `system_settings.operators`: global settings and caps, degraded mode, kill switch, blocked domains, `needs_attention` monitors, quota snapshots. Audited.
