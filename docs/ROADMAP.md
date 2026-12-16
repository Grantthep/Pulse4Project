# CloudPulse roadmap

Each phase ends with its acceptance criteria met, tests green in CI, and PROGRESS.md updated. No phase starts without the previous one accepted. Production deployment happens only with Grant's explicit approval.

## Phase 0 — Planning (this PR)
Deliverables: PRD, ARCHITECTURE, DATABASE, API, SECURITY, FREE_TIER_BUDGET, ROADMAP, AGENTS.md, PROGRESS.md.
Acceptance: Grant approves the architecture, revised limits and the SSRF decision.

## Phase 1 — Foundation
Scope
- Monorepo: pnpm workspaces, `apps/web`, `services/api`, `services/monitor`, `services/agent`, `packages/{shared,core,db}`; TypeScript strict, ESLint, Prettier, `Makefile` targets.
- Local stack: `supabase start`, `wrangler dev` for both Workers, `docker compose` (target fixture server, optional Ollama); `.env.example`.
- Migrations: profiles, organizations, members, invitations, audit logs, system settings, plans, subscriptions, usage counters; roles `cloudpulse_api`/`cloudpulse_worker`; RLS on all.
- Supabase Auth: email + password, GitHub OAuth, invite flow; JWT verification in Hono.
- API: health/readiness, `/me`, orgs, members, invitations, audit logs; problem+json errors; request ids; JSON logging; rate limiting (binding verified on Free, else fallback).
- Web: app shell (sidebar, theme, org switcher), sign-in/up/reset pages, org settings, members, audit log view.
- CI: lint, typecheck, Vitest, pgTAP, build, gitleaks, CodeQL, Dependabot.
Acceptance
- `make dev` brings the stack up from a clean clone using only documented steps.
- pgTAP: for every tenant table, a member of org A cannot read or change org B rows (select/insert/update/delete).
- API tests: role matrix enforced (viewer cannot write, member cannot manage members, last owner cannot be removed).
- Invites work without email; audit entries written for each membership change.
- Measured: Supabase base database size recorded in FREE_TIER_BUDGET.md.

## Phase 2 — Core monitoring MVP
Scope
- Domain verification (DNS TXT, HTTP file), URL policy module, DoH pre-check.
- Monitors CRUD with limits; heartbeat endpoint.
- Monitor Worker: dispatcher cron, `claim_due_checks` / `complete_checks`, lease fencing, semaphore of 5, manual redirects, keyword check, error categories, `worker_runs`.
- Dashboard summary/series endpoints and UI with real data; monitor detail page.
Acceptance
- Unit: URL policy rejects every case in the SSRF test corpus (IP literals in all notations, localhost variants, private suffixes, userinfo, bad ports, redirect to unverified host, redirect loops).
- Integration: two dispatchers running concurrently never record the same (monitor, scheduled_for) twice; a killed run's monitors are re-claimed after lease expiry; late completion with stale lease token is rejected.
- Canary SSRF experiment performed on a deployed preview Worker and results written into SECURITY.md §3.4 item 9.
- Measured over ≥ 3 days: dispatcher p50/p99 CPU time and subrequests per run, recorded in `docs/BENCHMARKS.md`; decision on raising the global cap to 100 (gate in FREE_TIER_BUDGET.md §5.3).

## Phase 3 — Reliability
Scope
- Incident state machine, auto open/resolve, timeline, acknowledge, assignment, notes.
- Notification outbox: Discord, Telegram (bot + chat linking), dedupe, cooldown, retry, delivery history; secrets encryption.
- Hourly rollups, daily retention, quota snapshot cron, degraded mode, kill switch.
- Encrypted nightly backup workflow + documented restore.
- Playwright e2e for sign-up → monitor → incident → alert (against local stack and fixture server).
Acceptance
- Concurrency test: simultaneous failures never create two open incidents for one monitor.
- Notification tests: 429 with `retry_after` honoured; 404 disables Discord channel; no secret appears in logs (log capture assertion).
- Retention test: rows older than retention removed in batches; rollups re-runnable.
- Restore drill: dump restored into a fresh local stack and row counts match.
- Measured detection time and alert latency in BENCHMARKS.md.

## Phase 4 — Infrastructure monitoring (built, PR 5)
Scope: Go agent (Windows, Linux amd64/arm64), registration and revocation, ingest endpoint, agent charts, CPU/memory/disk/offline rules, GitHub Releases with checksums, install docs (systemd unit, Windows service).
Acceptance: Go tests for collectors (with fakes), buffer bounds, backoff; agent resource use measured (CPU %, RSS) on both OSes and recorded; revoked token stops ingest within one upload; replayed batch creates no duplicates.

## Phase 5 — SaaS features (built, PR 6)
Scope: public status pages + components + maintenance windows, CloudPulse's own status page, team management polish, plan entitlements and usage page, API keys, billing provider interface (`none`).
Acceptance: status page privacy test suite (no URL, header, error text, unselected monitor, private event in payload or HTML); entitlement checks server-side for every limited resource; status page budget and stale-serving tested.

## Phase 6 — Advanced features and public site (built, PR 7)
Scope: marketing site (landing, features, interactive preview with labelled demo data, pricing, about, docs, FAQ, contact, legal drafts), SEO/OG/sitemap/robots, prerendering; optional local Ollama assistant with redaction; reporting (monthly uptime report per monitor, CSV export).
Acceptance: Lighthouse scores recorded (not targeted blindly); axe accessibility checks pass in Playwright; AI redaction unit tests prove no headers/tokens/URLs/query strings in prompts; platform passes all tests with AI disabled.

## Phase 7 — Production launch (prepared in PR 8; the deploy itself needs Grant's approval)
Scope: security review against SECURITY.md and OWASP ASVS L1; dependency audit; local load test with k6 against `wrangler dev` (never production); deploy workflow with protected environment; production Cloudflare + Supabase setup without payment methods; screenshots; README; known limitations; beta onboarding of up to 20 users.
Acceptance: all CI green; deploy performed only via approved workflow; 7 days of quota snapshots under budget before inviting more than 5 users.

## Later (not planned)
Agent-side checks for private/TCP/SSL targets, email notifications via a free provider without auto-billing, more regions, Stripe test mode, migration to dedicated workers/Redis/FastAPI when funded.
