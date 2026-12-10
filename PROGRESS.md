# CloudPulse development progress

Last updated: 2026-12-10 (Phase 2)

## Current phase
**Phase 2 — Core monitoring MVP: implemented, in review.** Grant asked on 2026-12-10 for Phases 2–7 to be built back to back without waiting for per-phase review; each phase still gets its own PR.

## Phase status
| Phase | Status | Notes |
|---|---|---|
| 0 Planning | ✅ Approved | See docs/ |
| 1 Foundation | ✅ Built, ⏳ in review | See Phase 1 log |
| 2 Core monitoring MVP | ✅ Built, ⏳ in review | See Phase 2 log |
| 3 Reliability | Not started | |
| 4 Infrastructure monitoring | Not started | |
| 5 SaaS features | Not started | |
| 6 Advanced + public site | Not started | |
| 7 Production launch | Not started | Needs explicit deploy approval |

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

## Next
Phase 3 — incidents, Discord/Telegram alerts, rollups and retention, quota guard, backups workflow, Playwright tests.

## Known limitations (by design, current plan)
- No Playwright end-to-end tests yet; they are scheduled for Phase 3 with the full sign-up → monitor → alert flow.
- The web bundle is ~780 kB before gzip (~230 kB gzipped); code splitting is planned with the marketing site in Phase 6.
- Workers Rate Limiting on the Free plan is configured but not yet verified on a real deployment (local `wrangler dev` simulates it).
- Org deletion also deletes that org's audit log (cascade).
- Cloud checks cannot report DNS lookup or connection timings, or TLS certificate details.
- Single check location per run (whichever Cloudflare colo runs the cron); no multi-region confirmation.
- Detection delay at defaults is up to ~11 minutes.
- Built-in Supabase email allows 2 emails per hour per project.
- If daily Worker or Hyperdrive quotas are exhausted, monitoring pauses until 00:00 UTC; gaps are shown as "no data".
- No provider-managed backups on Supabase Free; we rely on our own encrypted nightly dumps.

## Unfinished features
Everything in Phases 3–7. Custom request headers on monitors (Phase 3). Org API keys (Phase 5), Google OAuth (optional).

## Measured numbers
None yet. All numbers in docs are estimates until Phase 2 benchmarks.
