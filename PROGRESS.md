# CloudPulse development progress

Last updated: 2026-12-10

## Current phase
**Phase 0 — Planning: done, awaiting Grant's approval.** No application code exists yet.

## Phase status
| Phase | Status | Notes |
|---|---|---|
| 0 Planning | ✅ Docs written, ⏳ awaiting approval | See docs/ |
| 1 Foundation | Not started | Blocked on approval |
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

## Decisions waiting for Grant
1. Approve the architecture and revised limits.
2. Public or private GitHub repository (public recommended).
3. Invite-only beta sign-up.
4. Domain verification as a hard requirement.

## Known limitations (by design, current plan)
- Cloud checks cannot report DNS lookup or connection timings, or TLS certificate details.
- Single check location per run (whichever Cloudflare colo runs the cron); no multi-region confirmation.
- Detection delay at defaults is up to ~11 minutes.
- Built-in Supabase email allows 2 emails per hour per project.
- If daily Worker or Hyperdrive quotas are exhausted, monitoring pauses until 00:00 UTC; gaps are shown as "no data".
- No provider-managed backups on Supabase Free; we rely on our own encrypted nightly dumps.

## Unfinished features
Everything in Phases 1–7.

## Measured numbers
None yet. All numbers in docs are estimates until Phase 2 benchmarks.
