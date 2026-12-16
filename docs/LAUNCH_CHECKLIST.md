# Launch checklist for Grant

Everything here needs your accounts or your approval, so it was left for you. Each step is free;
never add a payment method. Do them in order. Tick them off in a copy of this file or in an issue.

## 1. GitHub (repository settings)
- [ ] Merge PRs 1 to 7 (already done if you asked Claude to merge).
- [ ] Settings → Environments → New environment `production` → **Required reviewers: Grantthep**,
      and "Deployment branches: main only".
- [ ] Settings → Code security: enable secret scanning and Dependabot alerts (free for public repos).
- [ ] Optional: branch protection on `main` requiring the CI checks.

## 2. Supabase (free plan, no card)
- [ ] Create a project (region close to your users, e.g. Singapore). Save the database password in
      your password manager.
- [ ] Authentication → Providers → Email: minimum password length **12**, no character
      requirements, confirm email on (matches `packages/db/supabase/config.jsonc`).
- [ ] Authentication → URL configuration: Site URL = your Pages address; redirect URLs = that
      address only.
- [ ] Copy the **session pooler** connection string (port 5432) for migrations and backups.
- [ ] Give the two app roles passwords (SQL editor, after the first migration run):
      `alter role cloudpulse_api login password '<random>'` and
      `alter role cloudpulse_worker login password '<random>'`.

## 3. Cloudflare (free plan, no card)
- [ ] Create an API token with: Workers Scripts edit, Workers Hyperdrive edit, Cloudflare Pages
      edit, Account settings read. Note your account id.
- [ ] Create a Pages project (direct upload) named e.g. `cloudpulse`.
- [ ] Create two Hyperdrive configs (free) pointing at the Supabase pooler: one logging in as
      `cloudpulse_api`, one as `cloudpulse_worker`. Note both ids.
- [ ] Worker secrets (once, from your computer):
      `wrangler secret put CHANNEL_SECRET_KEY --env production` in `services/api` **and**
      `services/monitor` (same 32-byte base64 value: `openssl rand -base64 32`);
      `wrangler secret put TELEGRAM_BOT_TOKEN --env production` in `services/monitor` (if using
      Telegram); `wrangler secret put TELEGRAM_WEBHOOK_SECRET --env production` in `services/api`
      (see docs/SETUP.md for the Telegram webhook).

## 4. GitHub environment `production` values
Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SUPABASE_DB_URL`,
`VITE_SUPABASE_PUBLISHABLE_KEY`.
Variables: `SUPABASE_URL`, `API_URL` (e.g. `https://cloudpulse-api.<you>.workers.dev`),
`SITE_URL` (e.g. `https://cloudpulse.pages.dev`), `PAGES_PROJECT`, `HYPERDRIVE_ID`,
`MONITOR_HYPERDRIVE_ID`, and `TELEGRAM_BOT_USERNAME` if you use Telegram (then register the
webhook as in docs/SETUP.md).
Repository secrets for backups: `SUPABASE_DB_URL`, `BACKUP_AGE_RECIPIENT` (docs/BACKUP_RESTORE.md).

## 5. Deploy (your approval)
- [ ] Actions → "Deploy to production" → Run workflow on `main`, components `database` first,
      confirm text `deploy production`, then approve the environment.
- [ ] Set the role passwords (step 2), then run it again with `all`.
- [ ] Check: `curl -I https://<site>` shows the CSP and HSTS headers; `<API_URL>/healthz` is ok.

## 6. After the first deploy
- [ ] Sign up, create your org, verify a domain you own, add a monitor, connect Discord or Telegram.
- [ ] Create CloudPulse's own status page (an org of its own) and publish it.
- [ ] Run the backup workflow once by hand and do the restore drill in docs/BACKUP_RESTORE.md.
- [ ] Re-run Lighthouse on the real site and replace the local numbers in PROGRESS.md.
- [ ] Watch quota snapshots for 7 days before inviting more than 5 users (ROADMAP Phase 7).
- [ ] Have the draft terms and privacy policy reviewed before relying on them.

## 7. Releasing the server agent
- [ ] Push a tag `agent-v0.1.0`; the "Agent release" workflow builds and attaches binaries and
      checksums.
