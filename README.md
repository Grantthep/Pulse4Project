# CloudPulse

Uptime and infrastructure monitoring for developers and small teams, built to run at **$0 per month** on Cloudflare and Supabase free plans.

> Status: **Phase 1 (foundation)**: accounts, organizations, roles, invitations and audit log. Monitoring starts in Phase 2. See [PROGRESS.md](PROGRESS.md).

## Quick start

```bash
pnpm install
make db-start   # Supabase CLI (Docker)
make dev        # API :8787, web :5173
```

Full steps: [docs/SETUP.md](docs/SETUP.md).

## Documents
| Doc | What it covers |
|---|---|
| [docs/SETUP.md](docs/SETUP.md) | Local setup and tests |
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
