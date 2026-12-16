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

| Command | What runs | Needs |
|---|---|---|
| `make test-db` | pgTAP suite (RLS coverage, tenant isolation, roles, invitations, limits) | Docker |
| `make test-unit` | shared + web unit tests, API integration tests against a throwaway database | Docker, Node |
| `make check` | Prettier, ESLint, TypeScript | Node |
| `cd packages/db && npx supabase test db` | same pgTAP files against the Supabase CLI database | Supabase running |

Without Docker, point the scripts at any Postgres 16 server that has pgTAP installed:
`DATABASE_ADMIN_URL=postgres://... scripts/test-db.sh` and `TEST_DATABASE_ADMIN_URL=postgres://... pnpm --filter @cloudpulse/api test`.

## Production

Deployment is a later phase and needs the owner's approval. It will use a Supabase Free project, a Cloudflare Hyperdrive config pointing at it, `wrangler deploy` for the API, and Cloudflare Pages for the web app, all on free plans with no payment method.
