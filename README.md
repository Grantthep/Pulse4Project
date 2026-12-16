# CloudPulse

Uptime and infrastructure monitoring for developers and small teams, built to run at **$0 per month** on Cloudflare and Supabase free plans.

> Status: **planning (Phase 0)**. No application code yet. The architecture and plan are waiting for approval.

## Planning documents
| Doc | What it covers |
|---|---|
| [docs/PRD.md](docs/PRD.md) | Product requirements, MVP scope, non-goals |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design, monitoring job lifecycle, ADRs |
| [docs/DATABASE.md](docs/DATABASE.md) | Schema, ER diagram, RLS, retention |
| [docs/API.md](docs/API.md) | REST contract |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model, SSRF decision, tenant isolation |
| [docs/FREE_TIER_BUDGET.md](docs/FREE_TIER_BUDGET.md) | Verified quotas and resource budgets |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Phases with acceptance criteria |
| [AGENTS.md](AGENTS.md) | Rules for contributors and AI agents |
| [PROGRESS.md](PROGRESS.md) | Progress tracker and known limitations |

## Stack
React + Vite + Tailwind + shadcn/ui on Cloudflare Pages · Hono on Cloudflare Workers · Cron Triggers with Postgres job leases · Supabase Postgres + Auth with row-level security · Go server agent · Discord and Telegram alerts · Vitest, Playwright, pgTAP, Go test · GitHub Actions.
