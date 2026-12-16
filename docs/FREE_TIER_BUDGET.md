# CloudPulse free-tier budget

Status: proposed, Phase 0 (planning). Quotas verified on 2026-12-10 against the official pages in [Sources](#sources).
Every number marked **(est.)** is an estimate made on paper. It must be replaced by a measured value in the phase named next to it. Nothing in this document is a benchmark result.

## 1. The rule

CloudPulse runs at **$0 per month**. No paid plan, no trial that converts, no overage billing. When a quota runs out, the app degrades in a documented way (section 7). It never switches to a paid service.

## 2. Verified provider quotas

### Cloudflare Workers (Free plan)

| Quota | Value | Why it matters to CloudPulse |
|---|---|---|
| Requests | 100,000 per day, reset 00:00 UTC | Shared by the API, agent uploads, heartbeats and status pages. Over the limit, requests get Error 1027. |
| CPU time per HTTP request | 10 ms | Every API handler must stay small. |
| CPU time per Cron Trigger | 10 ms | **The tightest limit in the design.** All monitor checks in one cron run share 10 ms of CPU. Waiting on the network does not count as CPU. |
| Cron wall-clock duration | 15 minutes | Not a constraint for 10 s check timeouts. |
| Subrequests per invocation | 50 (1,000 to Cloudflare services). Each redirect hop counts. | Caps checks + redirects + notifications per cron run. |
| Simultaneous open connections | 6 per invocation | Caps check concurrency at about 5, leaving one for the database. |
| Cron Triggers per account | 5 | We use 3, keep 2 in reserve. |
| Memory | 128 MB per isolate | Response bodies are read with a 64 KiB cap. |
| Fetch to IP literals | Not allowed; only hostnames | See SECURITY.md, SSRF. |
| `connect()` TCP sockets | Cloudflare IPs, localhost and private IPs disallowed; port 25 blocked | TCP monitoring is deferred (SECURITY.md). |
| Static asset requests | Free and unlimited | The web app costs no Worker requests. |

Unverified and therefore treated conservatively: whether Cron invocations count toward the 100,000 requests (we assume yes), and whether Service Binding calls are free on the Free plan (the pricing page marks that note "Workers Standard" only, so we do not rely on it).

### Cloudflare Pages (Free plan)

500 builds per month, 1 concurrent build, 20 minute build timeout, 20,000 files per site, 25 MiB per file. Pages Functions share the Workers request quota, so CloudPulse uses Pages for static files only.

### Cloudflare Hyperdrive (Free plan)

100,000 database queries per day, reset 00:00 UTC. Over the limit, queries fail with an error. Hyperdrive gives the Worker pooled Postgres connections to Supabase.

### Cloudflare Workers Rate Limiting binding

Generally available since 2025-09-19. Free-plan availability must be confirmed in Phase 1 by deploying it. Fallback: a Postgres token bucket on write endpoints only. We do not use Workers KV for rate limiting because KV Free allows only 1,000 writes per day.

### Supabase (Free plan)

| Quota | Value | Why it matters |
|---|---|---|
| Database size | 500 MB per project | Storage budget in section 4. |
| Compute | Nano: shared CPU, up to 0.5 GB RAM, 60 direct connections, 200 pooler clients, pool size 15 | Keep queries small, batch writes. |
| Egress | 5 GB uncached + 5 GB cached per month | Hyperdrive traffic counts. Budget in section 6. |
| Auth MAU | 50,000 | Not a constraint. |
| Auth emails (built-in SMTP) | **2 emails per hour per project** | Real constraint on sign-up and password reset. Section 7. |
| Auth endpoint rate limits | 30 requests per 5 min per IP on sign-up/recover/verify; 150 per 5 min on token | Fine for 20 beta users. |
| Realtime | 200 concurrent connections, 2 M messages per month | Optional; MVP uses polling. |
| Active projects | 2 | One production, one spare. Local dev uses the Supabase CLI in Docker. |
| Pausing | After 1 week of inactivity | The cron writes every minute, so a live deployment stays active. |
| Backups | Not included | We run our own encrypted `pg_dump` from GitHub Actions. |
| Log retention | 1 day | We keep our own `worker_runs` table. |

### Notification providers (free)

- Discord: global 50 requests per second per bot; per-webhook limits come from response headers; honour `retry_after` on 429; stop using a webhook after a 404; 10,000 invalid (401/403/429) requests per 10 minutes leads to a temporary IP ban.
- Telegram: about 1 message per second per chat, 20 per minute per group, about 30 per second overall without paid broadcasts.

## 3. Proposed limits, revised

The brief proposed 100 active monitors globally. The numbers below show that 100 does not fit one cron dispatcher's 50-subrequest budget with any margin, so **launch at 50 and raise to 100 only after Phase 2 measurements pass the gate in section 5.3.**

| Limit | Brief | Revised | Reason |
|---|---|---|---|
| Beta users | 20 | **20, invite-only** | Built-in auth email allows 2 per hour; invite links avoid email. |
| Monitors per user (per org, Free plan) | 5 | **5** | Unchanged. |
| Active monitors globally | 100 | **50 at launch, 100 after gate** | Subrequest and CPU budget (5.2). |
| Check interval | 5 min | **5 min minimum** | Unchanged. |
| Check timeout | bounded | **10 s** | Fits 6-connection waves well within 15 min. |
| Response body read | bounded | **64 KiB, only for keyword checks** | CPU and memory. |
| Redirects followed | – | **max 2, manual, same verified domain** | Each hop is a subrequest; SSRF. |
| Raw check retention | 7 days | **7 days** | Fits (section 4). |
| Aggregated history | 30 days | **30 days hourly** | Fits. |
| Server agents | – | **20 globally, 1 per user in beta** | Request budget. |
| Agent sampling | configurable | **60 s default, 30 s minimum** | Local only, costs nothing. |
| Agent upload | configurable | **every 5 min default and minimum, batched** | 288 Worker requests per agent per day. |
| Raw agent metrics retention | – | **7 days**, hourly 30 days | Fits. |
| Notifications | – | **max 4 sends per cron run (≤ 5,760/day theoretical), 15 min cooldown per monitor and channel** | Subrequests and provider limits. A global daily cap is not built; the cooldown and 10 channels per org bound it in practice. |
| Heartbeat pings | – | **1 per monitor per 5 min counted, extras rejected with 429** | Request budget. |
| Status page reads | – | **budget 30,000 per day, then serve stale** | Request budget. |

All limits live in the `system_settings` and `plans` tables so they change without a deploy.

## 4. Database storage

Sizes include tuple header, alignment, primary key index and an allowance for dead tuples, rounded up.

| Table | Row (est.) | Rows at 50 monitors | Size | Rows at 100 monitors | Size |
|---|---|---|---|---|---|
| `check_results` (7 days) | 150 B | 50 × 288 × 7 = 100,800 | 15 MB | 201,600 | 30 MB |
| `check_rollups_hourly` (30 days) | 120 B | 50 × 24 × 30 = 36,000 | 4.3 MB | 72,000 | 8.6 MB |
| `agent_metrics` (7 days, 20 agents, 60 s) | 140 B | 20 × 1,440 × 7 = 201,600 | 28 MB | same | 28 MB |
| `agent_metrics_hourly` (30 days) | 120 B | 20 × 24 × 30 = 14,400 | 1.7 MB | same | 1.7 MB |
| `worker_runs` (7 days) | 200 B | 3 crons ≈ 1,465 / day × 7 | 2 MB | same | 2 MB |
| `notification_deliveries` (30 days) | 400 B | ≤ 200 / day × 30 | 2.4 MB | same | 2.4 MB |
| `audit_logs` (90 days) | 400 B | ~200 / day × 90 | 7.2 MB | same | 7.2 MB |
| `monitor_rollups_daily` (400 days, Phase 6) | 100 B | 50 × 400 = 20,000 | 2 MB | 40,000 | 4 MB |
| Tenancy, monitors, incidents, status pages | – | small | < 5 MB | – | < 5 MB |
| Supabase system schemas (auth, storage, extensions) | – | – | ~ 30 MB (est., measure in Phase 1) | – | ~ 30 MB |
| **Total** | | | **≈ 98 MB** | | **≈ 119 MB** |

That is 20–24 % of the 500 MB quota (est.). Storage is not the binding constraint. Alerts: warning at 250 MB (50 %), degraded mode at 400 MB (80 %): retention shortens to 3 days raw and new monitors are refused.

Measurement: `pg_total_relation_size` per table is recorded daily into `quota_snapshots` from Phase 3.

## 5. Scheduled execution

### 5.1 Cron schedule (2 of 5 triggers, as built in Phase 3)

| Cron | Expression (UTC) | Work |
|---|---|---|
| Dispatcher | `* * * * *` | Claim ≤ 12 due monitors, run checks (5 at a time), write results, open/resolve incidents in the same transaction, then send ≤ 4 queued notifications. |
| Hourly maintenance | `7 * * * *` | Roll up the last 3 complete hours (upsert, re-runnable), retention deletes in batches of 5,000 per table, database size check → degraded mode, daily quota snapshot. |
| Reserved | – | Second dispatcher shard (section 5.3). |
| Reserved | – | Daily domain re-verification (not built yet). |
| Reserved | – | Spare. |

The planned separate daily job was folded into the hourly one: batched deletes every hour keep each run small. Reading Cloudflare usage from the GraphQL Analytics API needs an API token on the account, so it is left for Grant to enable; until then request usage is read from the Cloudflare dashboard.

Worst case per dispatcher invocation: 12 checks × 3 fetches (2 redirects) + 4 notifications + 1 database connection = 41 of 50 subrequests (est., to be measured).

Cron changes take up to 15 minutes to propagate and invocations can be missed in that window. The scheduler is catch-up safe: a monitor that is overdue is simply claimed in the next run.

### 5.2 Per-invocation budget for the dispatcher

At 5-minute intervals the dispatcher must run `monitors / 5` checks every minute.

| Item | 50 monitors | 100 monitors |
|---|---|---|
| Checks per run | 10 | 20 |
| Redirect hops (worst case, max 2 per check, typical 0–1) | ≤ 10 budgeted (hops beyond the budget mark the check `redirect_budget`) | ≤ 20 |
| Database queries via Hyperdrive (claim, insert results, update state + incidents, outbox read, outbox update) | 5 | 5 |
| Notification sends | ≤ 5 | ≤ 5 |
| **Subrequests** | **≤ 30 of 50** | **≤ 50 of 50, no margin** |
| Waves at 5 concurrent, 10 s timeout, worst case | 2 waves ≈ 20 s | 4 waves ≈ 40 s |
| CPU (est.) | ~0.2–0.4 ms per check for request setup, header parse and serialization → ~4 ms + driver ~2 ms | ~8 ms + 2 ms: **at the 10 ms limit** |

Whether Hyperdrive queries count against the 50 general subrequests or the 1,000 Cloudflare-service subrequests is not stated; we assume the worse case (50).

### 5.3 Gate for raising the global cap to 100

Phase 2 measures p50/p99 `cpuTime` and subrequest count per dispatcher run from Workers Logs over 7 days at 50 monitors. Raise to 100 only if both hold:
- p99 CPU ≤ 5 ms at 10 checks per run, so 20 checks project to ≤ 10 ms with no margin; if that projection fails, add the second shard instead:
- **Second shard**: a second Worker (`cloudpulse-monitor-b`) with its own cron, claiming only monitors where `shard = 1`. Each shard gets its own 10 ms and 50 subrequests. This uses the 4th cron trigger.

## 6. Requests, queries and egress per day

### Worker requests (limit 100,000/day)

| Source | Assumption | Per day |
|---|---|---|
| Crons | 1,440 + 24 + 1, counted to be safe | 1,465 |
| Agent uploads | 20 agents × 288 | 5,760 |
| Heartbeat pings | 10 heartbeat monitors × 288 | 2,880 |
| Dashboard API | 20 users × 500 (60 s polling, paused when the tab is hidden) | 10,000 |
| Public status pages | budget cap | 30,000 |
| Telegram webhook updates (chat linking) | small | < 100 |
| **Total** | | **≈ 50,200 (50 %)** |

Auth traffic goes from the browser straight to Supabase Auth and costs no Worker requests. Static files are free.

### Hyperdrive queries (limit 100,000/day)

| Source | Per day |
|---|---|
| Dispatcher 1,440 × 6 (claim, complete, run log, deliveries, offline-agent check, connect) | 8,640 |
| Maintenance | ~300 |
| Agent uploads 5,760 × 2 (one `ingest_agent_metrics` call + role/claims setup) | 11,520 |
| API-key requests: one extra `authenticate_api_key` query each, inside the dashboard budget (keys replace browser polling) | (incl.) |
| Heartbeats 2,880 × 1 | 2,880 |
| Dashboard 10,000 × 2 | 20,000 |
| Status pages: payload cached in isolate memory for 30 s (built in Phase 5, stale copy served for 10 min if the DB fails); budget 1 query per request worst case | 30,000 |
| **Total worst case** | **≈ 73,300 (73 %)** |

This is the second-tightest budget. Mitigations, in order: in-isolate status snapshot cache (best effort, isolates are short-lived); lower the status page budget; move status page reads to a single Supabase RPC over PostgREST (no Hyperdrive query). The DB access layer is an interface so the API can use Hyperdrive or a direct `postgres` connection over `connect()` to the Supavisor pooler without code changes in handlers.

Note: we do not rely on the Workers Cache API because it does not take effect on `*.workers.dev` hostnames, and we have no paid domain.

### Supabase egress (5 GB uncached per month)

Dashboard responses are paginated and pre-aggregated (≤ 20 KB each): 10,000 × 20 KB × 30 ≈ 6 GB worst case, **over budget**. So: dashboards read hourly rollups (≈ 3 KB per chart series) and the 24-hour view reads raw rows for one monitor at a time. Revised: ≈ 10,000 × 5 KB × 30 = 1.5 GB plus status pages 30,000 × 2 KB × 30 = 1.8 GB plus writes ≈ 3.5 GB per month (70 %). Measured monthly from the Supabase usage page from Phase 3.

### Outbound check traffic

Checks use `GET` or `HEAD` as configured; non-keyword checks cancel the body after headers, so outbound bytes per check are small. At 50 monitors that is 14,400 checks per day, an average of one request per monitored site every 5 minutes, which is well within normal monitoring behaviour and nowhere near flooding (Supabase AUP 3.2, Cloudflare terms 2.2.1(b)).

## 7. Running out: graceful degradation

| Trigger | Detected by | Behaviour |
|---|---|---|
| Worker requests ≥ 80 % by hourly projection | Hourly cron reads GraphQL Analytics | `degraded_mode = requests`: status pages serve last snapshot with "updated at" time, dashboard polling slows to 5 min, new heartbeats rejected. Monitoring keeps running. |
| Worker requests exhausted | Error 1027 | API routes are fail-closed (users see an error page, not silently wrong data). Crons may also stop; the next day's first run catches up. Documented on the status page. |
| Hyperdrive ≥ 80 % | hourly count from `worker_runs` and API counters | Same as requests, plus status page budget halves. |
| Hyperdrive exhausted | query errors | Dispatcher records nothing for that window; results are not invented. Gap shown as "no data" in charts, not as downtime. |
| DB ≥ 80 % (400 MB) | daily size check | Raw retention drops to 3 days; new monitors refused with a clear message. |
| Auth emails | Supabase 2/hour | Beta is invite-only with link tokens; GitHub OAuth available; password reset shows "may take up to an hour". A free SMTP provider can be plugged into Supabase later only if it has no auto-billing. |
| Global monitor cap | insert check | "Beta capacity reached" message and waitlist flag. |

## 8. Accounts and safety settings

- Cloudflare account on the Free plan, **no payment method added**, Workers Paid plan never enabled. Worker routes default to fail-closed.
- Supabase organization on the Free plan, no payment method.
- GitHub repository public (unlimited Actions minutes for public repos; private repos get a monthly minute quota).
- Nobody runs load tests against production. k6-style tests only run against `wrangler dev` and the local Supabase stack.

## Sources

Retrieved 2026-12-10.

- Cloudflare Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Cloudflare Workers pricing (static assets free, KV and Durable Objects Free limits): https://developers.cloudflare.com/workers/platform/pricing/
- Cloudflare Cron Triggers: https://developers.cloudflare.com/workers/configuration/cron-triggers/
- Cloudflare Workers known issues (no fetch to IP addresses): https://developers.cloudflare.com/workers/platform/known-issues/
- Cloudflare TCP sockets (`connect()` restrictions): https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/
- Cloudflare Pages limits: https://developers.cloudflare.com/pages/platform/limits/
- Cloudflare Hyperdrive pricing: https://developers.cloudflare.com/hyperdrive/platform/pricing/
- Cloudflare Workers Rate Limiting GA: https://developers.cloudflare.com/changelog/2025-09-19-ratelimit-workers-ga/
- Cloudflare Workers Cache API: https://developers.cloudflare.com/workers/runtime-apis/cache/
- Cloudflare Self-Serve Subscription Agreement: https://www.cloudflare.com/terms/
- Supabase pricing: https://supabase.com/pricing
- Supabase compute and disk: https://supabase.com/docs/guides/platform/compute-and-disk
- Supabase Auth rate limits: https://supabase.com/docs/guides/auth/rate-limits
- Supabase Acceptable Use Policy: https://supabase.com/aup
- Discord rate limits: https://docs.discord.com/developers/topics/rate-limits
- Telegram Bot FAQ: https://core.telegram.org/bots/faq

## Phase 6 additions
- Daily rollups: one extra statement in the hourly maintenance run (upsert for 2 days, then a batched delete). No new cron, no subrequests beyond the existing database connection.
- Reports: one query per report request, from an authenticated user; not cached (private data). Expected volume is a few requests per org per month.
- Marketing site: static files on Pages (free, unlimited); no Worker requests. The optional AI assistant talks to the user's own computer and costs nothing on our side.
