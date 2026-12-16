# CloudPulse development progress

Last updated: 2026-12-16 (Phase 7)

## Current phase
**Phase 7 — Production launch preparation: implemented, in review. Not deployed: deploying needs Grant's accounts and approval (docs/LAUNCH_CHECKLIST.md).** Grant asked on 2026-12-10 for Phases 2–7 to be built back to back without waiting for per-phase review; each phase still gets its own PR.

## Phase status
| Phase | Status | Notes |
|---|---|---|
| 0 Planning | ✅ Approved | See docs/ |
| 1 Foundation | ✅ Built, ⏳ in review | See Phase 1 log |
| 2 Core monitoring MVP | ✅ Built, ⏳ in review | See Phase 2 log |
| 3 Reliability | ✅ Built, ⏳ in review | See Phase 3 log |
| 4 Infrastructure monitoring | ✅ Built, ⏳ in review | See Phase 4 log |
| 5 SaaS features | ✅ Built, ⏳ in review | See Phase 5 log |
| 6 Advanced + public site | ✅ Built, ⏳ in review | See Phase 6 log |
| 7 Production launch | ✅ Prepared, ⏳ in review | Deploy itself waits for Grant (LAUNCH_CHECKLIST) |

## Phase 0 log
- Inspected environment: no existing CloudPulse repository; created a new monorepo with planning docs only.
- Verified Cloudflare Workers/Pages/Hyperdrive and Supabase Free quotas and both providers' acceptable-use terms (sources in docs/FREE_TIER_BUDGET.md).
- Lowered the global active monitor cap from 100 to **50 at launch**, with a measured gate to 100 (subrequest and 10 ms CPU limits per cron run).
- Decided domain ownership verification is mandatory for HTTP monitors because Workers `fetch` resolves DNS internally and resolved IPs cannot be validated.
- Deferred TCP, DNS and SSL-expiry monitors; dropped email/Slack/generic webhooks for the initial release.

## Phase 1 log
- Monorepo: pnpm workspaces, TypeScript strict, ESLint (bans `dangerouslySetInnerHTML`), Prettier, Makefile.
- Database (`packages/db`): profiles, organizations, members, invitations, subscriptions, usage counters, audit logs, plans, system settings. RLS enabled and forced on every table; users can only read; all writes go through audited `SECURITY DEFINER` functions in the `app` schema. Beta user cap (20) and org cap (3 per user) enforced in the database.
- API (`services/api`): Hono on Workers. Supabase JWT verification (JWKS, or HS256 for local), per-transaction RLS context as role `cloudpulse_api`, RFC 9457 errors, request ids, JSON logs with redaction, Workers Rate Limiting bindings, OpenAPI 3.1 at `/v1/openapi.json`. Routes: health, readiness, me, orgs, members, invitations, audit log.
- Web (`apps/web`): React + Vite + Tailwind. Sign in/up, GitHub OAuth button, password reset, invite acceptance, org creation and switching, members and invitations, settings (rename, leave, delete), audit log, account, light/dark/system theme, collapsible sidebar, toasts, skeletons, empty states, strict CSP via `_headers`.
- CI: format, lint, typecheck, unit tests, web build, Worker dry-run bundle, dependency audit, pgTAP and API integration tests on Postgres 16, gitleaks, CodeQL, Dependabot.

### Phase 1 test results (run locally on 2026-12-10, Postgres 16)
- pgTAP: 5 files, 54 assertions, all passing. A deliberately weakened RLS policy made the isolation test fail, as it should.
- API integration (Vitest, real Postgres, connecting as `cloudpulse_api`): 17 tests passing.
- Web (Vitest + Testing Library): 6 tests passing. Shared schemas: 6 tests passing.
- `wrangler dev` smoke test: `/readyz`, `POST /v1/orgs` and `GET /v1/me` worked inside the Workers runtime against Postgres.
- Not run here: `docker compose`, `make` targets and the Supabase CLI stack (no Docker daemon in the build environment), and the GitHub Actions workflows (they run on the PR).

## Phase 2 log
- Database migration `20261210000200_monitoring.sql`: verified domains, monitors (schedule + lease on the row), check results keyed by `(monitor_id, scheduled_for)`, worker runs. Users read a column subset of `monitors` (lease and token-hash columns are hidden). Plan limit (5), global active cap (50, in `private.system_settings`), kill switch `monitoring_enabled`.
- `worker.claim_due_checks` uses `FOR UPDATE SKIP LOCKED` and a fresh lease token; `worker.complete_checks` ignores any result whose lease token no longer matches (fencing), inserts idempotently and runs the up/down state machine with failure and recovery thresholds. Five internal errors in a row set `needs_attention` instead of reporting downtime.
- `packages/core`: SSRF URL policy (no IP literals in any notation, no internal or reserved suffixes, no IP-echo DNS services, no userinfo, ports 80/443/8080/8443), check runner (manual redirects ≤ 2 inside the verified domain, hard timeout, 64 KiB keyword read, error categories), heartbeat evaluation, DNS TXT and HTTPS-file verification.
- `services/monitor`: cron Worker (`* * * * *`), 14 checks per run, 5 concurrent, runs as `cloudpulse_worker`, writes a `worker_runs` row per tick.
- API: domains, monitors (CRUD, pause/resume, results, chart series, token rotation), dashboard, public `/heartbeat/{token}`.
- Web: Domains page with copyable DNS/file instructions, Monitors list, create/edit form, monitor detail (stats, response-time chart with 24h/7d, check history with "failures only"), live Overview dashboard. Data refreshes every minute while the tab is visible.

### Phase 2 test results (run locally on 2026-12-10, Postgres 16)
- pgTAP: 6 files, 92 assertions (38 new): domain coverage rules, plan and global caps, column privileges, tenant isolation, claim ordering, no double claim, wrong/stale lease tokens rejected, lease expiry re-claim, thresholds, pause, kill switch, heartbeat rate limit.
- Core: 75 tests, including a 42-case SSRF corpus and 5 blocked-redirect cases.
- Monitor Worker: 8 tests against Postgres, including two concurrent claimers never sharing a monitor and the worker role being unable to read tables.
- API: 28 integration tests (11 new). Web: 12. Shared: 12.
- `wrangler dev --test-scheduled`: a cron tick claimed a monitor, ran the check and stored the result and run record inside the Workers runtime.
- Not done yet (needs a real deployment, so it is on Grant's checklist): the canary SSRF experiment on a preview Worker and 3-day CPU/subrequest measurements (`docs/BENCHMARKS.md`).

## Phase 3 log
- Migration `20261210000300_reliability.sql`: incidents (one open per monitor via a partial unique index), incident timeline, notification channels (Discord webhook encrypted; Telegram linked with a one-time code), delivery outbox with dedupe, cooldown, backoff and auto-disable, hourly rollups, retention, daily quota snapshots, degraded mode (database ≥ 400 MB: 3-day raw retention, no new monitors).
- `worker.complete_checks` now opens and resolves incidents in the same transaction, and internal errors no longer count as downtime. Pausing a monitor resolves its automatic incident.
- `packages/core`: AES-GCM secret encryption bound to the org id; Discord and Telegram senders (mentions disabled, HTML escaped, `retry_after` honoured, channel disabled on 404/403).
- Monitor Worker: sends up to 4 notifications after each minute's checks; hourly maintenance cron at :07.
- API: incidents (list, create, detail with timeline, update, acknowledge, notes, postmortem), channels (CRUD, test, Telegram link code), delivery history, Telegram bot webhook, 30-day chart series from rollups.
- Web: Incidents list and detail (status, severity, assignee, timeline, public notes, postmortem as plain text), Notifications page (Discord/Telegram setup with link instructions, per-event toggles, test button, delivery history), open incidents on the Overview.
- Backups: nightly `backup.yml` (data-only dumps of auth.users + app schemas, age-encrypted, 7-day artifacts, skips until secrets exist), `scripts/restore.sh`, `docs/BACKUP_RESTORE.md`.
- E2E: Playwright test of sign-up → email confirmation → org → domain → Discord channel → monitor → failing check → incident → Discord alert → acknowledge → recovery → resolved alert, against the real web app, API in workerd and Postgres, with a fake Supabase Auth.

### Phase 3 test results (run locally on 2026-12-10, Postgres 16)
- pgTAP: 7 files, 133 assertions (41 new), including: no duplicate open incident, internal errors ignored, cooldown, channel/monitor filters, viewers cannot see channels or deliveries, secrets and payloads unreadable, retry_after honoured, 404 disables, 5-attempt limit, rollups match raw data and are re-runnable, retention removes rows older than 7 days, degraded mode.
- Core: 87. Monitor Worker: 13 (incl. "no secret appears in logs"). API: 36. Web: 12. Shared: 12. E2E: 1 Playwright scenario, passing.
- Restore drill: two local databases dumped, encrypted, restored into a fresh migrated database; every table's row count matched.
- Not measured yet (needs a deployment): detection time and alert latency (BENCHMARKS.md).

## Phase 4 log
- Migration `20261210000400_agents.sql`: agents (token prefix + SHA-256 hash, host info, health, last sample, per-agent thresholds), raw metrics keyed on `(agent_id, ts)`, hourly rollups, agent incidents (one open per agent and rule), `app.create_agent` / `revoke_agent` / `delete_agent` / `update_agent`, `app.ingest_agent_metrics` (anon; auth, rate limit, idempotent insert, thresholds, offline recovery), `worker.check_agents_offline`, `worker.run_agent_maintenance`. Beta limit 1 agent per org, 20 globally.
- API: agent CRUD, thresholds, chart metrics (24h/7d raw, 30d rollups), `POST /agent/metrics` with `Authorization: Agent …`, 64 KB body cap, 401/403/422/429 mapped for the agent.
- Monitor Worker: offline check every minute (shard 0, before notifications), agent rollups and retention in the hourly maintenance.
- Go agent `services/agent`: Linux (`/proc`, `statfs`) and Windows (kernel32) collectors, 1,440-sample ring buffer with drop counter, batches of ≤ 30, exponential backoff with jitter, `Retry-After`, stop on 401/403, graceful shutdown with a final flush, Windows service support, hardened systemd unit.
- Web: Servers page (register, one-time token with Linux/Windows install commands, list), server detail (CPU/memory/disk small-multiple charts with threshold lines, 24h/7d/30d, health warnings, thresholds form, revoke, delete), Servers card on the Overview.
- CI: Go job (gofmt, vet for Linux and Windows, `go test -race`, cross-build 4 targets, govulncheck). `agent-release.yml` publishes binaries + `checksums.txt` on `agent-v*` tags.
- Docs: AGENT.md (install, options, behaviour, alerts), API §9, ARCHITECTURE §7 and ADRs 023–026, budget update.

### Phase 4 test results (run locally on 2026-12-17)
- pgTAP: 8 files, 163 assertions (30 new): token format and hash-only storage, plan limit, roles, tenant isolation, wrong secret and unknown prefix give the same answer, batch accepted, **replayed batch creates no duplicates**, stale and out-of-range samples, 30-sample cap, rate limit, CPU and disk incidents open once and resolve, offline reported once and resolved by the next upload, rollups match raw data, retention, **revoked token stops ingest**.
- Go: collectors with fake `/proc` and `statfs`, ring buffer bounds (100,000 pushes keep 1,440), upload status mapping, backoff growth/cap/jitter floor, backlog drains in 30-sample batches without repeats, rejected batch dropped, revoked token stops `Run`, graceful shutdown flushes. All pass with `-race`; `GOOS=windows go vet` clean; 4 cross-builds OK.
- API: 7 new tests (43 total). Monitor Worker: 14. Web: 15. Core: 87. Shared: 12. Lint, typecheck, gitleaks clean.
- Live smoke: the real agent binary uploaded to the real API in workerd (`wrangler dev`) backed by Postgres; the agent row showed host info and the sample.

## Phase 5 log
- Migration `20261210000500_saas.sql`: status pages and components, maintenance windows (≤ 7 days) that suppress automatic incidents and alerts, org API keys (read/write scopes, expiry, revocation), `app.get_usage`, `app.get_public_status` (field whitelist), `private.plan_feature`, role cap for API keys in `private.require_role`. Beta: 1 status page, 3 API keys.
- API: status page CRUD + components, public `GET /v1/public/status/{slug}` with a 30 s isolate cache and 10-minute stale serving, maintenance CRUD, API keys CRUD + `ApiKey` auth scheme, usage, `GET /v1/plans`. New error codes `LIMIT_STATUS_PAGES`, `LIMIT_API_KEYS`.
- Web: public status page at `/status/:slug` (overall state, components with 30-day bars, public updates, maintenance), Status pages editor (publish, component picker with public names), Maintenance page, Usage and API page (meters, key creation shown once, revoke).
- Billing: `BillingProvider` interface with only `none` (`packages/shared/src/saas.ts`).
- CloudPulse's own status page: created like any other once deployed (on Grant's checklist).
- Docs: API §10–11, ADRs 027–031, SECURITY §4, budget note.

### Phase 5 test results (run locally on 2026-12-17)
- pgTAP: 9 files, 204 assertions (41 new): status page roles, limit, cross-org access, unpublished and unknown slugs, payload privacy (no URL, host, internal name, cause, status code, timing, private note, email, UUID), real uptime numbers, maintenance suppresses incidents but keeps state, public maintenance listed, API key format/hash/scopes/expiry/revocation, role cap via `cp_max_role`, usage counts.
- API: 10 new tests (53 total) incl. stale serving with the database down, key confined to its org, read key cannot write, write key cannot do admin actions, revoked key 401.
- Web: 5 new tests (20 total). Playwright: 2 specs (new: public page HTML contains no internal details).

## Phase 6 log
- Reports: migration `20261210000600_reports.sql` adds `monitor_rollups_daily` (org_id, RLS forced, viewer policy, 400-day retention), `worker.rollup_days`, `worker.run_report_maintenance` (called by the hourly maintenance run after hourly rollups) and `app.get_monthly_report`. API `GET /v1/orgs/{org}/reports/monthly?month=YYYY-MM[&format=csv]` with CSV formula-injection protection. Web **Reports** page with a 13-month picker and CSV download.
- Optional local AI assistant: `packages/shared/src/assistant.ts` (`redact`, `buildIncidentPrompt`, loopback-only Ollama URL schema); web settings card in Account, "Explain this incident" panel that shows the redacted prompt first; CSP allows only `http://localhost:11434` and `http://127.0.0.1:11434`. Docs: `docs/AI_ASSISTANT.md`.
- Marketing site (`apps/web/src/site`): landing, features, demo (labelled demo data), pricing, about, docs, FAQ, contact, terms and privacy drafts (noindex, labelled as not reviewed by a lawyer). Prerendered to static HTML at build time; per-page title, description, canonical and Open Graph tags; `sitemap.xml` and robots `Sitemap:` line when `SITE_URL` is set; `og.png` 1200×630.
- Accessibility: status and accent colors are now theme variables that meet WCAG AA contrast in light and dark; auth links are underlined; the public status view takes a heading level. axe checks in Playwright.
- Signed-in pages are lazy-loaded (ADR 036). `/` is now the landing page instead of a redirect.
- Docs: API §11a, ADRs 032–036, SECURITY §9–9b, budget §4 and Phase 6 notes, SETUP (`SITE_URL`).

### Phase 6 test results (run locally on 2026-12-16)
- pgTAP: 10 files, 218 assertions (14 new: report from raw data, no double counting after hourly and daily rollups, org_id on daily rows, no-data month, future month refused, cross-org report and rollup access refused, anon refused).
- API: 4 new tests (57 total): JSON counts, CSV headers and formula neutralising, bad and future month, other account gets 404.
- Shared: 12 new tests (24 total): CSV escaping, month helpers, redaction of URLs, hosts, query strings, IPv4/IPv6, emails, header values, bearer tokens, JWTs, `cpk_`/`cpa_` keys and long hex; prompt allow-list and caps; loopback-only Ollama URL.
- Web: 10 new tests (30 total): report formatting and table, assistant off by default, tampered URL refused, fetch goes only to loopback without credentials, site metadata, theme-init path list in sync, demo labelled, legal drafts labelled and noindex.
- Playwright: 27 passed (25 new: axe WCAG 2.1 A/AA on 12 public pages in light and dark themes with zero violations, plus one h1, title and description on every marketing page).
- Lighthouse 13.8.0, mobile preset, local `vite preview` of the production build (not a deployment), 2026-12-16:

| Page | Performance | Accessibility | Best practices | SEO | LCP | CLS |
|---|---|---|---|---|---|---|
| `/` | 96 | 100 | 100 | 100 | 1.0 s | 0 |
| `/pricing/` | 95 | 100 | 100 | 100 | 2.5 s | 0 |
| `/demo/` | 96 | 100 | 100 | 100 | 0.9 s | 0 |
| `/docs/` | 95 | 100 | 100 | 100 | 2.4 s | 0 |

  Real numbers on Cloudflare Pages will differ; re-run after deploy.
- Web build: main bundle 804 kB (238 kB gzip); signed-in pages split into lazy chunks (about 130 kB in total).

## Phase 7 log
- Security review against OWASP ASVS 5.0 Level 1 (`docs/SECURITY_REVIEW.md`). Fixed: F-1 per-IP rate limit before API key lookups, F-2 pinned JWT algorithms, F-3 password policy 12+ characters without composition rules (web form and `config.jsonc`; the production project must match). `pnpm audit`: no known vulnerabilities.
- Deploy workflow `.github/workflows/deploy.yml`: manual only, `main` only, typed confirmation, protected `production` environment, configuration check, migrations (`supabase db push`), API and monitor Workers (`wrangler deploy --env production`), Pages, smoke check. Production sections added to both `wrangler.toml` files (dry-run builds checked locally; nothing deployed).
- Local-only load test `tests/load` with a host guard and its unit test; results in `docs/LOAD_TEST.md`.
- README rewritten; `docs/LAUNCH_CHECKLIST.md` lists every manual step for Grant.

### Phase 7 test results (run locally on 2026-12-16)
- API: 2 new tests (59 total) for F-1 and F-2. Load guard: 2 node tests.
- Load test (local workerd + Postgres, 20 users, 10 clients): healthz p95 67 ms; monitors list p95 109 ms; 7-day series p95 127 ms; public status page p95 75 ms; no errors. Table in `docs/LOAD_TEST.md`.
- `wrangler deploy --dry-run --env production` for both Workers: bindings resolve (Hyperdrive id placeholders are filled by the workflow).

## Next
Grant's launch checklist (`docs/LAUNCH_CHECKLIST.md`), then 7 days of quota snapshots before inviting more than 5 users.

## Known limitations (by design, current plan)
- Domain re-verification (daily) is not built yet; a domain stays verified until removed.
- Telegram needs Grant to create a bot with @BotFather and register the webhook (see SETUP.md).
- The main web bundle is 804 kB before gzip (238 kB gzipped) even with lazy-loaded app pages; most of it is shared libraries.
- The local AI assistant has not been tried against a real Ollama here (no model in this environment); some browsers prompt before a public site can reach localhost.
- Workers Rate Limiting on the Free plan is configured but not yet verified on a real deployment (local `wrangler dev` simulates it).
- Org deletion also deletes that org's audit log (cascade).
- Cloud checks cannot report DNS lookup or connection timings, or TLS certificate details.
- Single check location per run (whichever Cloudflare colo runs the cron); no multi-region confirmation.
- Detection delay at defaults is up to ~11 minutes.
- Built-in Supabase email allows 2 emails per hour per project.
- If daily Worker or Hyperdrive quotas are exhausted, monitoring pauses until 00:00 UTC; gaps are shown as "no data".
- No provider-managed backups on Supabase Free; we rely on our own encrypted nightly dumps.

## Unfinished features
Deployment itself (waits for Grant). Agent network rates on Windows. Custom request headers on monitors. Latency alert rules. Org API keys (Phase 5), Google OAuth (optional).

## Measured numbers
- Agent (Linux amd64, Go 1.24, idle host, 2026-12-17): RSS 7.3 MB steady; CPU time under 10 ms in the first minute (below `/proc` tick resolution); binary 9.0 MB (Linux), 9.3 MB (Windows). Windows resource use still needs a Windows machine.
- Everything else in docs is an estimate until a deployment exists (see Grant's checklist).
