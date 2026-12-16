# CloudPulse development progress

Last updated: 2026-12-10 (Phase 1)

## Current phase
**Phase 1 — Foundation: implemented, in review.** Phase 0 docs were approved on 2026-12-10.

## Phase status
| Phase | Status | Notes |
|---|---|---|
| 0 Planning | ✅ Approved | See docs/ |
| 1 Foundation | ✅ Built, ⏳ in review | See Phase 1 log |
| 2 Core monitoring MVP | Not started | |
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

## Next
Phase 2 — domain verification, HTTP monitors, cron dispatcher with Postgres leases, dashboard. Starts after Phase 1 is reviewed.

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
Everything in Phases 2–7. Org API keys (Phase 5), Google OAuth (optional).

## Measured numbers
None yet. All numbers in docs are estimates until Phase 2 benchmarks.
