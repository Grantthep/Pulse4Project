# CloudPulse database design

Status: proposed. Postgres on Supabase Free (500 MB). Migrations are plain SQL under `packages/db/supabase/migrations`, applied with the Supabase CLI. All timestamps are `timestamptz` stored in UTC; the UI converts to the viewer's time zone.

Conventions: `uuid` primary keys (`gen_random_uuid()`) for entities, composite keys for time series; `created_at`/`updated_at` on entities; every tenant table has `org_id uuid not null references organizations on delete cascade`, RLS enabled and forced; enums as Postgres enums.

## 1. ER diagram

```mermaid
erDiagram
  AUTH_USERS ||--|| PROFILES : has
  PROFILES ||--o{ ORGANIZATION_MEMBERS : joins
  ORGANIZATIONS ||--o{ ORGANIZATION_MEMBERS : has
  ORGANIZATIONS ||--o{ INVITATIONS : sends
  ORGANIZATIONS ||--o{ API_KEYS : owns
  ORGANIZATIONS ||--o{ VERIFIED_DOMAINS : proves
  ORGANIZATIONS ||--o{ MONITORS : owns
  VERIFIED_DOMAINS ||--o{ MONITORS : authorizes
  MONITORS ||--o{ CHECK_RESULTS : produces
  MONITORS ||--o{ CHECK_ROLLUPS_HOURLY : summarized_in
  MONITORS ||--o{ INCIDENTS : triggers
  INCIDENTS ||--o{ INCIDENT_EVENTS : timeline
  ORGANIZATIONS ||--o{ AGENTS : registers
  AGENTS ||--o{ AGENT_METRICS : reports
  AGENTS ||--o{ AGENT_METRICS_HOURLY : summarized_in
  ORGANIZATIONS ||--o{ NOTIFICATION_CHANNELS : configures
  NOTIFICATION_CHANNELS ||--o{ NOTIFICATION_RULES : used_by
  NOTIFICATION_RULES ||--o{ NOTIFICATION_DELIVERIES : creates
  ORGANIZATIONS ||--o{ STATUS_PAGES : publishes
  STATUS_PAGES ||--o{ STATUS_PAGE_COMPONENTS : lists
  MONITORS ||--o{ STATUS_PAGE_COMPONENTS : shown_as
  ORGANIZATIONS ||--o{ MAINTENANCE_WINDOWS : schedules
  MAINTENANCE_WINDOWS ||--o{ MAINTENANCE_MONITORS : covers
  MONITORS ||--o{ MAINTENANCE_MONITORS : in
  ORGANIZATIONS ||--o{ AUDIT_LOGS : records
  PLANS ||--o{ SUBSCRIPTIONS : defines
  ORGANIZATIONS ||--|| SUBSCRIPTIONS : has
  ORGANIZATIONS ||--o{ USAGE_COUNTERS : tracks

  ORGANIZATIONS {
    uuid id PK
    text name
    citext slug UK
    uuid created_by
    timestamptz created_at
  }
  ORGANIZATION_MEMBERS {
    uuid org_id PK,FK
    uuid user_id PK,FK
    member_role role
    timestamptz created_at
  }
  INVITATIONS {
    uuid id PK
    uuid org_id FK
    citext email
    member_role role
    bytea token_hash UK
    timestamptz expires_at
    timestamptz accepted_at
  }
  API_KEYS {
    uuid id PK
    uuid org_id FK
    text name
    text prefix UK
    bytea key_hash
    text_array scopes
    timestamptz expires_at
    timestamptz revoked_at
  }
  VERIFIED_DOMAINS {
    uuid id PK
    uuid org_id FK
    text domain
    verify_method method
    text token
    domain_status status
    timestamptz verified_at
    inet_array last_resolved
  }
  MONITORS {
    uuid id PK
    uuid org_id FK
    uuid domain_id FK
    monitor_type type
    text url
    int interval_s
    int timeout_ms
    monitor_state state
    timestamptz next_run_at
    uuid lease_token
    timestamptz lease_expires_at
    smallint shard
  }
  CHECK_RESULTS {
    uuid monitor_id PK,FK
    timestamptz scheduled_for PK
    timestamptz checked_at
    bool ok
    smallint status_code
    int response_ms
    smallint error_category
    char3 colo
  }
  CHECK_ROLLUPS_HOURLY {
    uuid monitor_id PK,FK
    timestamptz hour PK
    int checks
    int failures
    int avg_ms
    int p95_ms
    int max_ms
  }
  INCIDENTS {
    uuid id PK
    uuid org_id FK
    uuid monitor_id FK
    text title
    severity severity
    incident_status status
    timestamptz started_at
    timestamptz resolved_at
    uuid assigned_to
  }
  INCIDENT_EVENTS {
    uuid id PK
    uuid incident_id FK
    uuid org_id FK
    event_kind kind
    text body
    bool public
    uuid created_by
  }
  AGENTS {
    uuid id PK
    uuid org_id FK
    text name
    text token_prefix UK
    bytea token_hash
    text hostname
    text os
    timestamptz last_seen_at
    timestamptz revoked_at
  }
  AGENT_METRICS {
    uuid agent_id PK,FK
    timestamptz ts PK
    real cpu_pct
    real mem_pct
    real disk_pct
    bigint net_rx_bps
    bigint net_tx_bps
    bigint uptime_s
  }
  AGENT_METRICS_HOURLY {
    uuid agent_id PK,FK
    timestamptz hour PK
    real cpu_avg
    real cpu_max
    real mem_avg
    real disk_max
  }
  NOTIFICATION_CHANNELS {
    uuid id PK
    uuid org_id FK
    channel_type type
    text name
    bytea config_enc
    smallint key_version
    bool enabled
  }
  NOTIFICATION_RULES {
    uuid id PK
    uuid org_id FK
    uuid channel_id FK
    rule_event event
    uuid monitor_id
    uuid agent_id
    real threshold
    int cooldown_s
  }
  NOTIFICATION_DELIVERIES {
    uuid id PK
    uuid org_id FK
    uuid rule_id FK
    text dedupe_key UK
    delivery_status status
    smallint attempts
    timestamptz next_attempt_at
    text last_error
  }
  STATUS_PAGES {
    uuid id PK
    uuid org_id FK
    citext slug UK
    text title
    text accent_color
    bool published
  }
  STATUS_PAGE_COMPONENTS {
    uuid id PK
    uuid status_page_id FK
    uuid monitor_id FK
    text display_name
    smallint sort
  }
  MAINTENANCE_WINDOWS {
    uuid id PK
    uuid org_id FK
    text title
    timestamptz starts_at
    timestamptz ends_at
  }
  MAINTENANCE_MONITORS {
    uuid window_id PK,FK
    uuid monitor_id PK,FK
  }
  AUDIT_LOGS {
    bigint id PK
    uuid org_id FK
    uuid actor_user_id
    text action
    text target_type
    uuid target_id
    jsonb metadata
    timestamptz created_at
  }
  PLANS {
    text id PK
    text name
    jsonb limits
    jsonb features
  }
  SUBSCRIPTIONS {
    uuid org_id PK,FK
    text plan_id FK
    text provider
    text status
  }
  USAGE_COUNTERS {
    uuid org_id PK,FK
    text metric PK
    date period PK
    bigint value
  }
```

System tables (no org, not exposed through RLS to users): `system_settings(key, value jsonb)`, `worker_runs`, `quota_snapshots(day, metric, value, source)`.

Sessions are managed by Supabase Auth (`auth.sessions`, `auth.refresh_tokens`); CloudPulse does not duplicate them. "Monitoring workers" from the master plan become `worker_runs` rows (one per cron invocation) because Workers are not long-lived processes.

## 2. Key tables in detail

### `monitors`
| Column | Type | Notes |
|---|---|---|
| `type` | enum `http`, `keyword`, `heartbeat` | TCP/DNS/SSL deferred (SECURITY.md §3.6) |
| `url` | text | null for heartbeat; must be under `domain_id` |
| `method` | enum `GET`, `HEAD` | |
| `expected_status` | int4multirange | default `{[200,400)}` |
| `headers_enc` | bytea | AES-GCM encrypted JSON |
| `keyword`, `keyword_mode` | text, enum `present`/`absent` | ≤ 128 chars |
| `interval_s` | int | `check (interval_s >= 300)` and ≥ plan minimum |
| `timeout_ms` | int | `check (timeout_ms between 1000 and 10000)` |
| `failure_threshold`, `recovery_threshold` | smallint | 1–10, default 2 |
| `latency_threshold_ms` | int null | degraded state when exceeded |
| `state` | enum `pending`, `up`, `degraded`, `down`, `paused` | |
| `consecutive_failures`, `consecutive_successes` | smallint | |
| `next_run_at`, `lease_token`, `lease_owner`, `lease_expires_at` | | job lease fields |
| `shard` | smallint default 0 | dispatcher shard |
| `heartbeat_token_hash` | bytea | heartbeat only |
| `needs_attention` | bool | dead-letter flag |

Indexes: `(next_run_at) where active and not paused` (partial, dispatcher), `(org_id, created_at desc)`, `unique (org_id, name)`.

### `check_results`
Primary key `(monitor_id, scheduled_for)` doubles as idempotency key and the time-series index for "results for one monitor in a time range". `error_category` is a smallint mapped to an enum in code to keep rows small. No secondary indexes. Rows ~150 B with index (FREE_TIER_BUDGET.md §4).

### `incidents`
`create unique index one_open_incident_per_monitor on incidents (monitor_id) where status <> 'resolved';` — duplicate prevention. Index `(org_id, started_at desc)`.

### `notification_deliveries`
`unique (dedupe_key)`; partial index `(next_attempt_at) where status in ('pending','retrying')`. `payload` holds rendered text only, no secrets.

### `agent_metrics`
Primary key `(agent_id, ts)`; insert `on conflict do nothing` makes re-sent batches idempotent.

## 3. Row-level security

```sql
create schema private;

create function private.has_org_role(p_org uuid, p_min member_role)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.organization_members m
    where m.org_id = p_org
      and m.user_id = (select auth.uid())
      and m.role >= p_min   -- enum ordered viewer < member < admin < owner
  );
$$;

alter table monitors enable row level security;
alter table monitors force row level security;
create policy monitors_read  on monitors for select using (private.has_org_role(org_id, 'viewer'));
create policy monitors_write on monitors for insert with check (private.has_org_role(org_id, 'member'));
create policy monitors_upd   on monitors for update using (private.has_org_role(org_id, 'member')) with check (private.has_org_role(org_id, 'member'));
create policy monitors_del   on monitors for delete using (private.has_org_role(org_id, 'admin'));
```
The same pattern applies to every tenant table. `check_results` and rollups join through `monitors` with an `exists` policy. Lease and state columns on `monitors` are updatable only by `SECURITY DEFINER` worker functions (column-level `grant update (name, url, ...)` to `cloudpulse_api`).

Database roles:
- `cloudpulse_api`: `login`, no `bypassrls`, granted to `authenticated` policies through `set local role authenticated` + `request.jwt.claims` in each transaction.
- `cloudpulse_worker`: `login`, `execute` on worker functions only.
- `cloudpulse_backup`: read-only for `pg_dump`.

Public status pages read through `public.get_status_page(slug)` (`SECURITY DEFINER`), which returns only published pages, selected components (display name, state, daily uptime) and `public` incident events. It never returns URLs, headers, error details, IDs of unselected monitors or member data.

## 4. Retention and aggregation

| Function | Schedule | Does |
|---|---|---|
| `rollup_checks(hour)` | hourly | `insert ... select ... group by monitor_id` for the previous hour, `on conflict do update` (re-runnable). p95 via `percentile_disc`. |
| `rollup_agent_metrics(hour)` | hourly | same for agents |
| `purge_expired(batch int)` | daily | deletes raw rows older than retention in batches of 5,000 until done or 60 s |
| `reclaim_stale_leases()` | hourly | clears leases expired > 10 min (belt and braces; claims already ignore them) |

Uptime % = `1 - failures / checks` over rollups, excluding maintenance windows; dashboard numbers are always computed from these tables, never stored as constants.

## 5. Migrations and seeds

- One migration per change, forward-only, reviewed in PRs; `supabase db reset` rebuilds local from scratch in CI.
- `seed.sql` creates a demo org flagged `is_demo = true` with demo monitors pointed at the local docker target server only. Demo data never runs in production.

## 6. Backup and restore

Nightly `pg_dump --format=custom` of the `public` and `private` schemas (and `auth` users table export via Supabase CLI) from GitHub Actions, encrypted with `age`, kept 7 days as an Actions artifact. Restore: create a fresh Free project (or local stack), apply migrations, `pg_restore --data-only`. A restore drill is an acceptance criterion of Phase 3.
