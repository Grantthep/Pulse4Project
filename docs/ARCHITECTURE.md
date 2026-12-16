# CloudPulse architecture (zero-budget revision)

Status: proposed, awaiting approval. This document replaces the architecture in the original master plan wherever they conflict. Budget numbers come from [FREE_TIER_BUDGET.md](FREE_TIER_BUDGET.md); security reasoning from [SECURITY.md](SECURITY.md).

## 1. What changed from the master plan

| Master plan | Zero-budget revision | Why |
|---|---|---|
| Next.js on Vercel | React + Vite SPA on Cloudflare Pages, marketing routes prerendered | Static assets are free and unlimited on Cloudflare. |
| FastAPI + SQLAlchemy + Alembic | TypeScript + Hono on Cloudflare Workers; SQL migrations via Supabase CLI | No always-on server is free. |
| Self-managed auth, Argon2id | Supabase Auth (bcrypt-based, managed) | Password storage and email flows handled by the provider. |
| Redis queues and leases | Postgres job leases (`FOR UPDATE SKIP LOCKED` + lease tokens) | No free Redis without trial/billing risk; Postgres is enough at this scale. |
| Persistent Go monitoring workers | Cloudflare Cron Trigger dispatcher Worker | Free scheduled compute. Go remains for the server agent. |
| WebSocket real-time | 60 s polling (Supabase Realtime optional later) | Saves Worker requests; no Durable Objects needed. |
| Email, Slack, generic webhooks | Discord and Telegram only | Free, no SMTP. Generic webhooks reopen SSRF. |
| Hosted LLM | Optional local Ollama, called from the user's browser | No paid AI. |
| Stripe | No billing. Plan entitlements exist; provider interface is `none`. | $0 rule. |
| TCP, DNS, SSL-expiry monitors | Deferred (SECURITY.md §3.6) | Cannot be done safely or at all from Workers. |
| Private-network targets | Not supported from cloud; future: checks run by the user's own Go agent | SSRF. |

## 2. System diagram

```mermaid
flowchart LR
  subgraph Browser
    SPA[React SPA<br/>Cloudflare Pages static]
    OLL[(Optional local Ollama<br/>localhost:11434)]
  end
  subgraph Cloudflare Free
    API[api Worker<br/>Hono REST /v1]
    MON[monitor Worker<br/>Cron dispatcher + maintenance]
    HD[Hyperdrive<br/>pooled Postgres]
    RL[Rate Limiting binding]
  end
  subgraph Supabase Free
    AUTH[Supabase Auth]
    PG[(Postgres 500 MB<br/>RLS on every tenant table)]
  end
  AGENT[Go agent<br/>Windows / Linux]
  SITES[Verified customer<br/>HTTP endpoints]
  DIS[Discord webhooks]
  TG[Telegram Bot API]
  GHA[GitHub Actions<br/>CI + encrypted pg_dump]

  SPA -- sign in / refresh --> AUTH
  SPA -- Bearer JWT --> API
  SPA -. user-initiated, optional .-> OLL
  AGENT -- Agent token, batched HTTPS --> API
  API --> RL
  API --> HD --> PG
  MON --> HD
  MON -- GET/HEAD, 10 s timeout --> SITES
  MON --> DIS
  MON --> TG
  GHA --> PG
```

## 3. Components

### 3.1 `apps/web` — React SPA
- React, Vite, TypeScript strict, Tailwind, shadcn/ui, Lucide, Recharts, TanStack Query, React Hook Form + Zod.
- Router: React Router in framework mode with `prerender` for marketing, docs, pricing, legal and FAQ routes so they ship as static HTML with SEO and Open Graph tags; the app area is a client-side SPA.
- Auth via `@supabase/supabase-js` in the browser. The access token is sent to the API as `Authorization: Bearer`. Trade-off recorded in ADR-006.
- `_headers` file sets CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `frame-ancestors 'none'`.
- Public status pages are routes in the same SPA (`/s/:slug`) that call `GET /v1/public/status/:slug`.

### 3.2 `services/api` — Hono on Workers
- Modular: `routes/` (thin), `modules/<domain>/` (service + repository), `lib/` (auth, db, logging, errors, rate limit, crypto).
- Request pipeline: correlation id → structured JSON log → rate limit → JWT verify (Supabase JWKS, cached per isolate) → org membership + role check → Zod validation → handler → RFC 9457 problem responses.
- Database access through an interface `Db` with two implementations: Hyperdrive (default) and direct `postgres` over `connect()` to the Supavisor pooler (fallback).
- Every tenant query runs inside a transaction that first sets `request.jwt.claims` with `set_config(..., true)`, connecting as role `cloudpulse_api`, which has **no BYPASSRLS**. RLS is therefore enforced even if a handler forgets a `WHERE org_id`. Application checks (role, entitlement) run on top. Two layers, both tested.
- OpenAPI generated from Zod schemas with `@hono/zod-openapi`, served at `/v1/openapi.json`.

### 3.3 `services/monitor` — Cron Worker
Separate Worker so it deploys, scales (sharding) and is budgeted independently. Shares `packages/core` with the API.

- `scheduled()` routes on `controller.cron` to `dispatch`, `hourly` or `daily`.
- Connects as role `cloudpulse_worker`, which can only `EXECUTE` a small set of `SECURITY DEFINER` functions (`claim_due_checks`, `complete_checks`, `claim_notifications`, `complete_notifications`, maintenance functions). It cannot read tenant tables directly.

### 3.4 `services/agent` — Go server agent
- Single static binary per OS/arch (`windows/amd64`, `linux/amd64`, `linux/arm64`), built in CI, published to GitHub Releases (free).
- Collects CPU %, memory, disk usage per mount, network rx/tx rate, uptime, hostname, OS info using `gopsutil`. No process lists, arguments, environment variables or file contents.
- Samples every 60 s into an in-memory ring buffer (bounded, 24 h max), uploads a batch every 5 min with exponential backoff and jitter, gzip body.
- Reports its own version and health (last successful upload, buffer depth, dropped samples).
- Config: file + env vars; token stored with owner-only file permissions; HTTPS only, system trust store.

### 3.5 `packages/`
- `shared`: Zod schemas, API types, error codes, plan limits types. Used by web, api and monitor.
- `core`: monitor check runner, URL policy (SSRF rules), incident state machine, notification formatting, crypto helpers. Pure TypeScript, unit tested without Workers.
- `db`: `supabase/migrations/*.sql`, seed files (demo seed clearly flagged `is_demo = true`), pgTAP tests.

## 4. Monitoring job lifecycle

A "job" is the pair (`monitor_id`, `scheduled_for`). The schedule lives on the monitor row (`next_run_at`), so there is no unbounded job table to clean up, and the pair is the idempotency key for results.

```mermaid
stateDiagram-v2
  [*] --> Pending: monitor created, domain verified
  Pending --> Due: now >= next_run_at
  Due --> Leased: claim_due_checks (SKIP LOCKED, lease 90 s, lease_token)
  Leased --> Checked: fetch completes or times out (10 s)
  Checked --> Recorded: complete_checks(lease_token) inserts result ON CONFLICT DO NOTHING, advances next_run_at, updates counters
  Leased --> Due: lease expired (invocation crashed / hit limit)
  Recorded --> Due: next interval
  Recorded --> IncidentOpened: consecutive_failures >= failure_threshold
  IncidentOpened --> IncidentResolved: consecutive_successes >= recovery_threshold
  Due --> Paused: user pauses / domain verification lapses
  Paused --> Due: resume
```

### 4.1 Claim
```sql
-- inside claim_due_checks(p_limit int, p_shard int, p_runner text)
with due as (
  select id from monitors
  where active and not paused and shard = p_shard
    and next_run_at <= now()
    and (lease_expires_at is null or lease_expires_at < now())
  order by next_run_at
  limit p_limit
  for update skip locked
)
update monitors m
set lease_token = gen_random_uuid(),
    lease_expires_at = now() + interval '90 seconds',
    lease_owner = p_runner
from due where m.id = due.id
returning m.id, m.lease_token, m.next_run_at as scheduled_for, m.url, m.method, ...;
```
- `SKIP LOCKED` lets two dispatchers (or an overlapping run) claim disjoint sets: **duplicate job prevention**.
- An invocation that dies keeps its lease until expiry, then the monitor is claimed again: **no permanently lost jobs**.

### 4.2 Execute
- Runner validates the URL against the monitor's verified domain again (policy can change after creation).
- Concurrency: a semaphore of 5 (6-connection limit minus 1 for the database).
- `fetch` with `redirect: "manual"`, `AbortSignal.timeout(10_000)`. Redirect `Location` must stay on the same verified domain and scheme `https` (or `http` if the monitor allows it); max 2 hops.
- Body: cancelled after headers unless a keyword check, which reads at most 64 KiB.
- Result: `ok`, `status_code`, `response_ms` (wall-clock to headers), `error_category` (`timeout`, `dns`, `tls`, `connect`, `http_status`, `keyword`, `redirect_policy`, `redirect_budget`, `body_too_large`, `internal`), `colo` from `request.cf` of the invocation.
- Workers `fetch` does not expose DNS lookup or connection timings, so those fields stay null for cloud checks. The Go agent can fill them in future agent-side checks.
- Transient errors are retried once within the same run if budget remains (subrequests and time), with 1 s backoff. Retries never exceed the run's subrequest budget.

### 4.3 Complete (one batched call)
`complete_checks(jsonb)` in one transaction, for each item whose `lease_token` still matches (fencing token — a late, expired runner cannot overwrite a newer one):
1. `insert into check_results ... on conflict (monitor_id, scheduled_for) do nothing` — **idempotent**.
2. Update `consecutive_failures/successes`, `state`, `last_checked_at`, clear lease, set `next_run_at = greatest(scheduled_for + interval, now())` (skip, do not burst, after downtime of the dispatcher).
3. Incident transitions (section 5) and enqueue notifications into `notification_deliveries` with a `dedupe_key`.

### 4.4 Observability of the engine
Each invocation inserts a `worker_runs` row: cron, shard, started/finished, claimed, completed, subrequests used, errors, and degraded flags. Workers Logs provide `cpuTime` per invocation; Phase 2 adds a measured benchmark doc from those logs. Dead letters: a monitor that hits `internal` errors 5 times in a row is flagged `needs_attention` and shown in an admin view instead of retrying forever.

## 5. Incident lifecycle

- Open when `consecutive_failures` reaches `failure_threshold` (default 2). A partial unique index `unique (monitor_id) where status <> 'resolved'` makes a duplicate open incident impossible even under concurrency.
- Statuses: `investigating` → `identified` → `monitoring` → `resolved` (manual), plus automatic `resolved` when `consecutive_successes` reaches `recovery_threshold` (default 2).
- Acknowledge, assign, notes and postmortem are `incident_events` rows; public updates have `public = true` and are the only events a status page shows.
- Maintenance windows suppress incident creation and notifications for linked monitors; checks still run and are stored with a `in_maintenance` flag.

## 6. Notifications

- Outbox pattern: deliveries are rows; the dispatcher sends at most 5 per run (oldest first, `FOR UPDATE SKIP LOCKED`).
- `dedupe_key = rule_id:event:incident_id` (or `monitor_id:time_bucket` for latency events) with a unique index.
- Cooldown 15 min per monitor per channel; retries with exponential backoff (1, 5, 15, 60 min), max 5 attempts, then `failed` and shown in delivery history.
- Discord: honour `retry_after` on 429; on 404 disable the channel and notify in-app.
- Telegram: one CloudPulse bot. Users link a chat by sending `/start <one-time code>`; the bot token never leaves Worker secrets.
- In-app notifications: a `notifications` view over deliveries and incidents.

## 7. Server agent ingest

`POST /agent/metrics` (outside `/v1`) with `Authorization: Agent cpa_<prefix>_<secret>`. The API checks the token shape, validates the batch with zod (≤ 30 samples, 64 KB body) and calls `app.ingest_agent_metrics` as `anon`. That function locks the agent row by prefix, compares the SHA-256 of the secret, refuses revoked tokens and uploads closer than 50 s, inserts samples `on conflict (agent_id, ts) do nothing`, records host info and health, resolves an open offline incident, and evaluates CPU/memory (10-minute average, at least 2 samples) and disk (latest) thresholds, all in one transaction. Incidents use the same outbox as monitor incidents. The monitor Worker calls `worker.check_agents_offline()` once per minute (shard 0) and `worker.run_agent_maintenance()` hourly (rollups, 7-day raw and 30-day hourly retention). Agent and API code are in `services/agent` and `services/api/src/routes/agents.ts`; see AGENT.md.

## 8. Data lifecycle

| Data | Raw | Rollup | Job |
|---|---|---|---|
| Check results | 7 days | hourly, 30 days | hourly rollup, daily delete in 5,000-row batches |
| Agent metrics | 7 days | hourly, 30 days | same |
| Worker runs | 7 days | – | daily |
| Notification deliveries | 30 days | – | daily |
| Audit logs | 90 days | – | daily |
| Monitor daily rollups (reports) | – | daily, 400 days | hourly job recomputes today and yesterday from hourly rollups |

Partitioning: not used at launch. At ~200,000 rows per table, batched deletes by primary key range are cheap. Revisit if a table passes 5 M rows (would need paid infrastructure anyway).

## 9. Environments and deployment

- **Local**: `supabase start` (Docker) for Postgres + Auth; `wrangler dev` for api and monitor (cron triggered via `/cdn-cgi/local/scheduled`); Vite dev server; `docker compose` adds a local target server (for monitor tests, including redirect and slow-response fixtures) and optional Ollama.
- **CI (GitHub Actions)**: lint, typecheck, Vitest (unit + `@cloudflare/vitest-pool-workers`), pgTAP via Supabase CLI, Go test/vet/govulncheck, Playwright against local stack, CodeQL, gitleaks, dependency audit. Build verification for web, Workers and agent.
- **Deploy**: manual `workflow_dispatch` with a protected `production` environment that requires Grant's approval. `wrangler deploy` and `supabase db push`. Nothing deploys on merge.
- **Hostnames**: `cloudpulse.pages.dev` (or the free name available), `cloudpulse-api.<account>.workers.dev`.
- **Backups**: nightly GitHub Actions job runs `pg_dump` against the pooler, encrypts with `age` to a public key (private key held offline by the owner), stores as an Actions artifact with 7-day retention. Restore steps documented in Phase 3.

## 10. Future migration path (not built now)

Interfaces that keep the door open: `Db` (Hyperdrive/direct/any Postgres), `CheckRunner` (Worker fetch → dedicated Go worker), `Scheduler` (cron + Postgres leases → Redis or a queue), `Notifier` (add email/Slack), `BillingProvider` (`none` → Stripe), `AiProvider` (local Ollama → hosted). Moving to FastAPI would reuse the SQL schema, RLS policies and the OpenAPI contract unchanged.

## 11. Architecture decision records

| ADR | Decision | Alternatives rejected | Consequence |
|---|---|---|---|
| 001 | Cloudflare Workers + Pages + Supabase, $0 | Vercel + Railway (trial/credit based), Fly.io (card required) | Hard CPU/subrequest limits shape the design. |
| 002 | Postgres leases instead of Redis | Upstash Redis free (another quota to watch), Durable Objects | One state store; SKIP LOCKED gives atomic claims. |
| 003 | Separate api and monitor Workers | One Worker | Independent budgets and sharding; slightly more config. |
| 004 | Hyperdrive by default, direct pooler fallback | supabase-js over PostgREST from Workers | Real SQL transactions for RLS context; 100k queries/day cap to watch. |
| 005 | Domain ownership verification required for every HTTP target | Open monitoring with IP denylist | Cannot validate resolved IPs inside Workers fetch; see SECURITY.md. |
| 006 | Supabase session in the browser, Bearer tokens to API | HTTP-only cookie session via a Worker BFF | No CSRF surface; XSS would expose tokens, so strict CSP is mandatory. Deviation from master plan, revisit when a BFF is affordable. |
| 007 | Polling instead of WebSockets | Durable Object WebSockets, Supabase Realtime | Simpler, cheaper on requests at this scale. |
| 008 | No table partitioning at launch | Daily partitions | Data volume is ~100 MB. |
| 009 | Discord + Telegram only | Email, Slack, generic webhook | $0 and no user-supplied arbitrary URLs. |
| 010 | Ollama called from the browser, opt-in | Server-side LLM | Server never sends data to an LLM; user controls their own model. |
| 011 | All user writes go through `SECURITY DEFINER` functions in an `app` schema that PostgREST does not expose; tables are read-only to `authenticated` | Table-level INSERT/UPDATE policies | One audited write path per action; a user calling Supabase's REST API directly can only read what RLS allows. |
| 012 | Invitations are one-time links the inviter shares, bound to the invitee's email | Supabase invite emails | Built-in email allows 2 per hour; the token sits in the URL fragment so it never reaches server logs. |
| 013 | Hono 4.x, not the 5.0 released two days before Phase 1 | Hono 5 | Prefer a stable line; revisit once 5.x has settled. |
| 014 | Charts are a small hand-written SVG component (`ResponseChart`) | Recharts, Chart.js | No extra ~100 kB dependency; works under the strict CSP; one series, hover crosshair, failures marked; the results table is the accessible table view. |
| 015 | The API performs domain verification itself (DoH JSON / HTTPS file) and records the outcome through `app.record_domain_check` | Verify in the database (no network), verify in the cron Worker | Immediate feedback in the UI; `app` functions are not exposed through PostgREST, so a user cannot call `record_domain_check` directly. |
| 016 | The monitor Worker connects as `cloudpulse_worker`, which can only execute `worker.*` functions | Service role key, API-internal endpoint | A leaked monitor connection string cannot read tenant tables (tested). |
| 017 | Per-run budget: at most 14 checks, 5 in flight, ≤ 2 redirects each | Unbounded batch | Worst case 14 × 3 fetches + 3 DB round trips stays under the 50-subrequest Free limit. 14 checks/min ≈ 70 per 5 minutes, enough for the 50-monitor cap; going to 100 needs a second cron shard (FREE_TIER_BUDGET.md §5.3). |
| 018 | Incidents open and resolve inside `worker.complete_checks`, in the same transaction as the state change | A separate incident job | No window where a monitor is down without an incident; the partial unique index makes duplicates impossible under concurrency (tested). |
| 019 | Discord webhook URLs are AES-256-GCM encrypted by the API with the org id as additional data; key only in Worker secrets | Supabase Vault, plaintext with RLS | A database leak or a backup does not expose webhooks; a ciphertext copied to another org fails to decrypt. |
| 020 | Notifications are sent from the dispatcher cron (≤ 4 per minute), not a separate trigger | A third cron | Keeps a trigger in reserve; budget still under 50 subrequests (FREE_TIER_BUDGET.md §5.1). |
| 021 | Backups are data-only dumps encrypted with age to an offline key; schema always comes from migrations | Full dumps, Supabase paid backups | $0, restorable into a fresh project, and GitHub never holds readable data. Drill documented in BACKUP_RESTORE.md. |
| 022 | End-to-end tests use a small fake Supabase Auth server and drive the real monitor code with fake outbound fetch | Full Supabase CLI stack in CI, real network checks | Runs anywhere Postgres runs, no external traffic, still exercises the real web app, API (workerd), migrations and worker functions. |
| 023 | Agent thresholds are evaluated inside the ingest transaction, offline detection in the per-minute cron | A separate rules job | Alerts arrive with the upload that caused them; no extra cron trigger; one DB call per upload. |
| 024 | Agent tokens are `cpa_<8-char prefix>_<43-char secret>`, looked up by prefix and verified by SHA-256 | bcrypt/argon2, JWTs | Lookup is an index hit; the secret has 256 bits of entropy so a fast hash is enough; prefix shows in the UI to tell tokens apart. |
| 025 | Agent server alerts go only to channels that cover all monitors | A separate agent channel filter | No schema change; monitor-scoped channels keep their meaning. Revisit if users ask for per-agent routing. |
| 026 | Agent binaries are unsigned; integrity via SHA-256 checksums in each GitHub Release | Code signing certificates | $0. Windows SmartScreen will warn on first run; documented in AGENT.md. |
| 027 | Status page payloads are built by one `SECURITY DEFINER` function that whitelists fields, not by filtering a richer query in the API | API-side redaction | One place to audit; the API never holds private fields for public requests; tested at three layers. |
| 028 | Public incident titles are generated from the component's display name | Show the internal title | Internal titles contain monitor names; generated titles cannot leak them. |
| 029 | Maintenance suppresses automatic incidents (and so alerts) but not checks or state | Pause monitors during maintenance | History stays complete and the page can still show real state after the window. |
| 030 | Org API keys act as their creator, capped at viewer/member by scope, enforced in the API and again in `private.require_role` via a `cp_max_role` claim | Service accounts with their own membership rows | No new principal type; RLS keeps working unchanged; a missed API check cannot escalate. |
| 031 | Billing provider is an interface with a single `none` implementation; plans are data | A Stripe integration behind a flag | $0 rule: nothing that could charge exists in the code. |
| 032 | Monthly reports read a new `monitor_rollups_daily` table (400 days) plus hourly and raw data for days not compacted yet | Keep 13 months of hourly rollups; compute reports from raw data | Hourly rows for a year would be ~24× larger; the daily table is ~4 MB (est.) at the beta ceiling of 100 monitors and makes a report one small query. |
| 033 | Marketing pages are prerendered at build time with `react-dom/server` (Vite SSR build + a Node script), and served as static files by Pages | Browser-based prerendering (Playwright) in the build; a separate static site generator | No browser needed in the Pages build; same components and styles as the app; zero runtime cost. |
| 034 | The SPA fallback still serves the landing page's HTML; `theme-init.js` marks non-site paths so the prerendered markup stays hidden until React renders | A separate SPA shell file and rewrite rules | Keeps the single `/* /index.html 200` rule that is known to work on Pages; no flash of landing content on app routes. |
| 035 | The optional AI assistant runs in the browser against the user's local Ollama (loopback only), with an allow-listed, redacted prompt | Server-side calls to Ollama or a hosted model | No cost, no data leaves the user's machine, and Workers cannot reach a user's localhost anyway. |
| 036 | Signed-in pages are lazy-loaded route chunks; marketing and auth pages stay in the main bundle | Full code splitting by vendor | Simple; keeps prerendered pages quick to become interactive. The main bundle is still dominated by shared libraries (Supabase client, Zod). |

