# CloudPulse

Uptime and infrastructure monitoring for developers and small teams, built to run at **$0 per month**
on the free plans of Cloudflare (Pages, Workers, Cron Triggers, Hyperdrive) and Supabase (Postgres, Auth).

**Live beta: [cloudpulse-e5p.pages.dev/sign-in](https://cloudpulse-e5p.pages.dev/sign-in)**

> Status: **free beta, live on Cloudflare and Supabase free plans.** Launch steps:
> [docs/LAUNCH_CHECKLIST.md](docs/LAUNCH_CHECKLIST.md). Progress and measured numbers:
> [PROGRESS.md](PROGRESS.md).

## What it does
- **Uptime checks**: HTTP and keyword checks every 5 minutes on verified domains; heartbeat monitors for cron jobs.
- **Server monitoring**: a small Go agent for Linux and Windows (CPU, memory, disk, load), with thresholds and offline alerts.
- **Incidents**: opened and resolved automatically, with timeline, acknowledgement, assignee, notes and postmortems.
- **Alerts**: Discord webhooks and Telegram, with cooldown, retry and encrypted secrets.
- **Status pages**: public pages with chosen components and names; no internal details leak.
- **Maintenance windows, monthly reports with CSV export, org API keys, usage against limits.**
- **Optional local AI assistant**: explains incidents with Ollama on your own computer, after redaction.
- Teams with owner, admin, member and viewer roles; audit log; row-level security on every table.

## Architecture
```
Browser ── Cloudflare Pages (React SPA + prerendered marketing pages)
   │
   ├── API Worker (Hono, /v1, OpenAPI) ──┐
   │                                     ├── Hyperdrive ── Supabase Postgres (RLS, SQL functions)
   └── Supabase Auth                     │
Cron ── Monitor Worker (checks, alerts, rollups, retention) ──┘
Go agent on your servers ── POST /agent/metrics
```
Design and decisions: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (36 ADRs). Free-tier limits and budgets:
[docs/FREE_TIER_BUDGET.md](docs/FREE_TIER_BUDGET.md).

## Quick start (local)
```bash
pnpm install
make db-start   # Supabase CLI (Docker), or plain Postgres for tests: see docs/SETUP.md
make dev        # API :8787, monitor :8788, web :5173
```

## Tests
| Command | What runs |
|---|---|
| `make test-db` | pgTAP: RLS coverage, tenant isolation, roles, limits, monitoring, incidents, agents, status pages, reports |
| `make test-unit` | Vitest: shared, core (URL policy, checks, crypto), API (against real Postgres), monitor, web |
| `make test-agent` | Go tests with the race detector |
| `make e2e` | Playwright: sign-up to alert, status page privacy, axe accessibility on public pages |
| `make load` | Local-only load test against `wrangler dev` (never production) |
| `make check` | Lint, typecheck, formatting |

## Documents
| Doc | What it covers |
|---|---|
| [docs/SETUP.md](docs/SETUP.md) | Local setup, tests, Telegram, `SITE_URL` |
| [docs/LAUNCH_CHECKLIST.md](docs/LAUNCH_CHECKLIST.md) | Owner's steps to deploy on free plans |
| [docs/PRD.md](docs/PRD.md) | Product requirements, MVP scope, non-goals |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design, job lifecycle, ADRs |
| [docs/DATABASE.md](docs/DATABASE.md) | Schema, RLS, retention |
| [docs/API.md](docs/API.md) | REST contract |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model, SSRF decision, tenant isolation |
| [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) | ASVS 5.0 L1 review and fixes |
| [docs/FREE_TIER_BUDGET.md](docs/FREE_TIER_BUDGET.md) | Verified quotas and resource budgets |
| [docs/LOAD_TEST.md](docs/LOAD_TEST.md) | Local load test method and results |
| [docs/AGENT.md](docs/AGENT.md) | Installing the server agent |
| [docs/AI_ASSISTANT.md](docs/AI_ASSISTANT.md) | Optional local AI assistant and its privacy rules |
| [docs/BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md) | Encrypted nightly backups and restore drill |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Phases with acceptance criteria |
| [AGENTS.md](AGENTS.md) | Rules for contributors and AI agents |

## Known limitations
- Checks every 5 minutes from one Cloudflare location per run; detection can take up to about 11 minutes.
- Only verified domains can be monitored; no TCP, ping or TLS-certificate checks from the cloud.
- Supabase Free has no backups (we keep our own encrypted dumps) and allows 2 auth emails per hour.
- If a daily free quota runs out, monitoring pauses until 00:00 UTC and the gap shows as "no data".
- The beta is capped at 20 accounts. Full list: [PROGRESS.md](PROGRESS.md#known-limitations-by-design-current-plan).

## Stack
React 19 + Vite + Tailwind 4 · Hono on Cloudflare Workers · Cron Triggers with Postgres job leases ·
Supabase Postgres + Auth with row-level security · Go agent · Discord and Telegram · Vitest, Playwright,
pgTAP, Go test · GitHub Actions (CI, CodeQL, gitleaks, backups, protected deploy).
