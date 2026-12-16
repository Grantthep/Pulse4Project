# AGENTS.md — rules for anyone (human or AI) working in this repository

Read this file, `PROGRESS.md` and the relevant `docs/*.md` before changing anything.

## Project in one paragraph
CloudPulse is an uptime and infrastructure monitoring SaaS that must run at **$0 per month** on Cloudflare (Pages, Workers, Cron Triggers, Hyperdrive) and Supabase (Postgres, Auth). Design is in `docs/ARCHITECTURE.md`; limits in `docs/FREE_TIER_BUDGET.md`; security in `docs/SECURITY.md`.

## Hard rules
1. **No paid resources.** Never add a paid service, enable billing, add a payment method, start a trial, or configure a fallback that could bill. If a feature needs one, stop and ask.
2. **No production actions without approval.** Do not run `wrangler deploy`, `supabase db push`, or anything against production unless Grant approved that specific action. Deploys happen only through the protected GitHub Actions environment.
3. **No fake data or results.** Demo/seed data must be flagged `is_demo = true` and only run locally. Never invent benchmark numbers, test results, coverage or screenshots. Estimates are labelled "(est.)".
4. **No secrets in git.** Only `.env.example`. Use `wrangler secret`, Supabase secrets and GitHub secrets.
5. **Tenant isolation is non-negotiable.** Every new table with tenant data gets `org_id`, RLS enabled and forced, policies, and pgTAP cross-tenant tests in the same PR.
6. **Outbound requests only through the URL policy in `packages/core`.** No other code may call `fetch` with a user-supplied URL. Monitor targets must be on a verified domain.
7. **Respect the budget.** Any change that adds cron work, subrequests, queries per request, rows per check or Worker requests must update `docs/FREE_TIER_BUDGET.md` with the new numbers.
8. **Never load test production.** Load tests run against `wrangler dev` and the local Supabase stack only.
9. **Ask before destructive operations**: dropping tables or columns with data, deleting branches you did not create, force-pushing shared branches, bulk deletes.

## Working method
- Build one phase at a time (`docs/ROADMAP.md`). Do not start a phase until the previous one is accepted.
- Inspect existing code before modifying it; do not rewrite working code without a reason stated in the PR.
- Keep modules small: route → service → repository; pure logic in `packages/core` with unit tests.
- Explain significant decisions as an ADR row in `docs/ARCHITECTURE.md` §11 (or a new file under `docs/adr/` once there are more than 15).
- Run the relevant tests after each milestone and fix failures before moving on.
- Update `PROGRESS.md` at the end of every work session: what was done, what is next, known limitations.

## Layout (target)
```
cloudpulse/
├── apps/web/                 React + Vite SPA, Cloudflare Pages
├── services/api/             Hono REST API Worker
├── services/monitor/         Cron dispatcher + maintenance Worker
├── services/agent/           Go server agent
├── packages/shared/          Zod schemas and shared types
├── packages/core/            URL policy, check runner, incident logic, crypto
├── packages/db/              supabase/ migrations, seeds, pgTAP tests
├── tests/e2e/                Playwright
├── tests/load/               local-only load scripts
├── infrastructure/docker/    docker compose fixtures (target server, Ollama)
├── docs/
├── scripts/
├── .github/workflows/
├── AGENTS.md
├── PROGRESS.md
└── README.md
```

## Commands
| Task | Command |
|---|---|
| Start everything locally | `make dev` |
| Unit + integration tests | `make test` |
| Database tests | `make test-db` |
| E2E (Phase 3) | `make e2e` |
| Lint + typecheck | `make check` |
| Trigger dispatcher locally (Phase 2) | `curl "http://localhost:8788/cdn-cgi/local/scheduled?cron=*+*+*+*+*"` |
| Start / stop Supabase | `make db-start` / `make db-stop` |
| Local load test (never production) | `make load` |
| Deploy | Actions → "Deploy to production" (Grant approves) |

## Code standards
- TypeScript strict, no `any` without a comment explaining why; Zod at every boundary.
- SQL parameterised only. No string-built SQL.
- Logs are JSON via the shared logger, with `request_id`; never log headers, tokens, webhook URLs or bodies.
- Errors are RFC 9457 problem responses with stable `code` values.
- UTC everywhere in storage and APIs.
- Go: `gofmt`, `go vet`, `govulncheck`, context cancellation on every I/O path.
- Commits: conventional style (`feat:`, `fix:`, `docs:`, `test:`, `chore:`); one concern per PR.
- Commits are authored as the repository owner (Grantthep). Do not add AI co-author or session trailers.
