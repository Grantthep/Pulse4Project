# Local setup

Everything runs locally for free. Nothing in these steps creates cloud resources.

## Prerequisites

- Node.js 22 (`.nvmrc`) and pnpm 10 (`corepack enable`)
- Docker (for the Supabase CLI stack and the test database)

## 1. Install

```bash
pnpm install
```

## 2. Start Supabase (Postgres + Auth)

```bash
make db-start          # runs `supabase start` in packages/db, applies migrations
cd packages/db && npx supabase status   # shows URLs and keys
```

Give the API's database role a local password (once per fresh database; never reuse it anywhere else):

```bash
psql postgres://postgres:postgres@127.0.0.1:54322/postgres \
  -c "alter role cloudpulse_api login password 'change-me-locally'"
```

Local auth sends confirmation emails to the Supabase CLI's mail catcher (Mailpit), shown by `supabase status`.

## 3. Configure the API Worker

```bash
cp services/api/.dev.vars.example services/api/.dev.vars
```

- `DATABASE_URL` uses the `cloudpulse_api` role, not `postgres`, so row-level security applies exactly as in production.
- `SUPABASE_JWT_SECRET`: if `supabase status` prints a JWT secret, put it here. If your CLI version signs tokens with asymmetric keys, leave it empty and the API verifies tokens through the JWKS endpoint instead.

### Monitor Worker (optional locally)

```bash
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -c "alter role cloudpulse_worker login password 'local-worker-only'"
cp services/monitor/.dev.vars.example services/monitor/.dev.vars
make dev-monitor
# trigger one cron tick:
curl 'http://localhost:8788/__scheduled?cron=*+*+*+*+*'
```

Locally there is no real DNS record to verify, so mark a test domain verified by hand:
`update public.verified_domains set status = 'verified', verified_at = now() where domain = 'example-you-own.com';`

### Alerts (optional locally)

Add to `services/api/.dev.vars` and `services/monitor/.dev.vars` the same key:

```bash
echo "CHANNEL_SECRET_KEY=$(openssl rand -base64 32)"
```

For Telegram, create a bot with @BotFather, then set `TELEGRAM_BOT_TOKEN` (monitor Worker), and `TELEGRAM_BOT_USERNAME` + `TELEGRAM_WEBHOOK_SECRET` (API). Telegram can only call a public HTTPS URL, so linking works on a deployed API: register it once with
`curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<api-host>/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>&allowed_updates=[\"message\"]"`.

## 4. Configure the web app

```bash
cp apps/web/.env.example apps/web/.env.local
```

Set `VITE_SUPABASE_PUBLISHABLE_KEY` to the publishable (anon) key from `supabase status`.

## 5. Run

```bash
make dev     # API on http://localhost:8787, web on http://localhost:5173
```

Sign up at http://localhost:5173/sign-up, confirm through Mailpit, create an organization, and invite a second local user from **Members**.

## Tests

`make e2e` runs the Playwright test (web + API in `wrangler dev` + Postgres + a fake Supabase Auth). The first time, install the browser: `pnpm --filter @cloudpulse/e2e exec playwright install chromium`.


| Command | What runs | Needs |
|---|---|---|
| `make test-db` | pgTAP suite (RLS coverage, tenant isolation, roles, invitations, limits) | Docker |
| `make test-unit` | shared + web unit tests, API integration tests against a throwaway database | Docker, Node |
| `make test-agent` | Go agent: gofmt, vet, tests | Go 1.24+ |
| `make check` | Prettier, ESLint, TypeScript | Node |
| `cd packages/db && npx supabase test db` | same pgTAP files against the Supabase CLI database | Supabase running |

Without Docker, point the scripts at any Postgres 16 server that has pgTAP installed:
`DATABASE_ADMIN_URL=postgres://... scripts/test-db.sh` and `TEST_DATABASE_ADMIN_URL=postgres://... pnpm --filter @cloudpulse/api test`.

## Server agent (optional locally)

Register a server in the web app (Servers), then run the agent against your local API:
`CLOUDPULSE_TOKEN=cpa_… go run ./services/agent/cmd/cloudpulse-agent run -url http://localhost:8787 -allow-http -debug`.
It uploads every 5 minutes; stop it with Ctrl+C to force an upload. `go run ./services/agent/cmd/cloudpulse-agent once` prints one sample. Install guide: docs/AGENT.md.

## Production

Marketing pages are prerendered by `pnpm --filter @cloudpulse/web build`. Set `SITE_URL` (for example `https://cloudpulse.pages.dev`, no trailing slash) in the Pages build environment so the build writes `sitemap.xml`, the `Sitemap:` line in `robots.txt`, canonical links and Open Graph image URLs; without it those are skipped with a warning.

Deployment is a later phase and needs the owner's approval. It will use a Supabase Free project, a Cloudflare Hyperdrive config pointing at it, `wrangler deploy` for the API, and Cloudflare Pages for the web app, all on free plans with no payment method.
