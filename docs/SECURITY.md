# CloudPulse security model

Status: proposed. Covers the zero-budget architecture (Cloudflare Workers + Pages, Supabase, Go agent).

## 1. Assets and trust boundaries

| Asset | Where | Threat |
|---|---|---|
| Tenant data (monitors, results, incidents, agents, audit) | Supabase Postgres | Cross-tenant read/write |
| Notification secrets (Discord webhook URLs, Telegram chat ids) | Postgres, encrypted | Leak via logs, API, backups |
| Agent tokens, API keys, heartbeat tokens | Postgres, hashed | Theft, replay |
| Provider accounts (Cloudflare, Supabase, GitHub) | Owner | Abuse → suspension under provider terms |
| Outbound check capability | monitor Worker | SSRF, scanning, flooding third parties |

Boundaries: browser ↔ API Worker; agent ↔ API Worker; monitor Worker ↔ internet; Workers ↔ Postgres; public ↔ status pages.

## 2. Tenant isolation

1. **Database**: RLS enabled and forced on every table with an `org_id`. Policies use `private.is_org_member(org_id, min_role)` (`SECURITY DEFINER`, `search_path` pinned). The API connects as `cloudpulse_api` (no `BYPASSRLS`) and sets the JWT claims per transaction, so RLS applies to every API query.
2. **Application**: every route under `/v1/orgs/:orgId` checks membership and role before the handler runs; IDs from the path are always combined with `org_id` in queries.
3. **Worker role**: the monitor Worker uses `cloudpulse_worker`, which can only execute named `SECURITY DEFINER` functions.
4. **Tests**: pgTAP tests prove user A cannot select, update or delete org B's rows in every table; API integration tests repeat that over HTTP; status page tests prove only selected components and public events appear.

Roles: `owner` (billing-level, delete org, transfer), `admin` (members, channels, settings), `member` (monitors, incidents), `viewer` (read-only).

## 3. SSRF and outbound abuse (honest assessment)

### 3.1 What the master plan asked for
Validate resolved IP addresses and every redirect destination before connecting, block private, loopback, link-local and metadata ranges, and add network egress restrictions.

### 3.2 What Cloudflare Workers allow
- `fetch()` accepts hostnames only, not IP literals (documented).
- **DNS resolution happens inside `fetch()`. The Worker never sees the IP it connects to and cannot pin a resolved IP.** A pre-check via DNS-over-HTTPS can be defeated by DNS rebinding (short TTL, different answer at connect time). So "validate the resolved IP before connecting" **cannot be guaranteed** in this environment.
- `connect()` documents that Cloudflare IPs, localhost and private network IPs are disallowed. For `fetch()` to a hostname that resolves to a private range, Cloudflare does not document the behaviour.
- We cannot configure egress firewall rules on Workers.

### 3.3 What that means in practice
- There is **no internal network to pivot into**: no VPC, no instance metadata service, no admin panel behind the Worker. The classic SSRF impact (stealing cloud credentials) is much smaller than on a VM.
- The real risks are: (a) using CloudPulse to send traffic to third parties who did not consent, including scanning and flooding — which breaches Cloudflare terms §2.2.1 and §2.7 and Supabase AUP §2.3, §3.1, §3.2 and could get the accounts suspended; (b) reaching services on Cloudflare's own network or loopback if the undocumented behaviour turns out permissive; (c) leaking response content from non-public hosts.

### 3.4 Decision: domain ownership verification is mandatory
Required answer to the brief: **an allowlist built from verified domains is needed; plain IP filtering is not enough on Workers.** Controls, all of them enforced server-side:

1. **Verified domains only.** An HTTP monitor can only target a hostname under a domain its organization has verified:
   - DNS TXT `_cloudpulse-challenge.<domain>` = `cp-verify=<token>` (covers the domain and its subdomains), or
   - HTTP file `https://<host>/.well-known/cloudpulse-verification.txt` containing the token (covers that exact host only).
   - Tokens are 128-bit random, per org and domain. Re-verified every 7 days by the daily cron; failure pauses monitors after a 48 h grace period and notifies the org.
   - A domain can be verified by several orgs (shared ownership is legitimate) but each must prove it.
2. **URL policy (syntactic, before anything else)**: scheme `https` (or `http` per monitor); no userinfo; no IP literals in any notation (decimal, octal, hex, IPv6, IPv4-mapped); no `localhost`, single-label names, `.local`, `.internal`, `.localhost`, `.arpa`, `.test`, `.invalid`; ports 80, 443, 8080, 8443 only; hostname IDNA-normalised; length ≤ 2,048.
3. **DNS pre-check as defence in depth**: at verification time and at most hourly per domain (cached in `verified_domains`), resolve A/AAAA via DoH and refuse private, loopback, link-local, CGNAT, multicast, reserved, documentation, `169.254.169.254`, `fd00:ec2::254`, IPv4-mapped and NAT64 forms. This does not stop rebinding, but it blocks the simple cases and costs few subrequests.
4. **Redirects**: `redirect: "manual"`; each `Location` is re-checked against the URL policy and must stay on a verified domain of the same org; max 2 hops.
5. **Request limits**: methods `GET` and `HEAD` only; no request body; custom headers allow-listed (`Accept`, `User-Agent` suffix, `Authorization` for the customer's own API, custom `X-*`), values ≤ 1 KiB, stored encrypted; fixed `User-Agent: CloudPulse-Monitor/x (+https://<site>/bot)`.
6. **Response handling**: body never returned to the user; only status, timing, error category and (for keyword checks) a boolean match. This removes the read-back channel that makes SSRF useful.
7. **Rate**: 5-minute minimum interval, one check per monitor per interval, global cap of 50/100 monitors. This keeps traffic to any target at normal monitoring levels.
8. **Kill switch**: `system_settings.monitoring_enabled` and per-domain `blocked` flag, plus a public abuse contact on the bot info page.
9. **Phase 2 canary test** (documented, not assumed): from a deployed Worker, fetch hostnames we control that resolve to `127.0.0.1`, `10.0.0.1`, `169.254.169.254` and `::1`, and record the result in this file. It changes only the wording of the residual-risk statement; controls 1–8 stay regardless.

### 3.5 Isolated agent for private targets
Internal or private targets are **not** monitored from the cloud. A future "agent checks" feature lets the user's own Go agent, running inside their network and under their authority, perform HTTP/TCP checks and report results. That moves the network authority to the person who owns the network.

### 3.6 Monitor types and whether they are safe here
| Type | Decision | Reason |
|---|---|---|
| HTTP/HTTPS, REST API availability | Enabled with §3.4 | Validated by verification + policy. |
| Keyword | Enabled | Same as HTTP; 64 KiB read cap; boolean result only. |
| Heartbeat (inbound) | Enabled | No outbound request at all. |
| TCP port | Deferred | `connect()` blocks private targets per docs, but open port probing looks like scanning (Supabase AUP §2.3). Could be added later for verified domains and a small port allowlist. |
| DNS | Deferred | Only via DoH subrequests; low value for cost. |
| SSL certificate expiry | Not possible in Workers | `fetch` does not expose the peer certificate. Candidate for agent checks. |

## 4. Authentication and sessions

- Supabase Auth: email + password (minimum 12 characters, no composition rules, per ASVS 5.0 V6.2; leaked-password check if available on Free), GitHub OAuth (free). Google OAuth optional.
- Email confirmation required; invite-only beta uses one-time invite links (hash stored, 7-day expiry) so onboarding does not depend on the 2-emails-per-hour limit.
- Access tokens short-lived (1 h default), refresh token rotation and reuse detection enabled.
- API verifies JWTs locally with Supabase's JWKS (asymmetric signing keys), checks `aud`, `iss`, `exp`.
- **Deviation from master plan**: tokens live in browser storage, not HTTP-only cookies (ADR-006). Consequence: no CSRF exposure because the API ignores cookies; XSS would expose tokens, so CSP is strict (`script-src 'self'`, no inline scripts, no `unsafe-eval`), React escaping only, `dangerouslySetInnerHTML` banned by lint rule, user markdown (postmortems, incident updates) rendered through a sanitizer with an allowlist.
- **Org API keys** (Phase 5): `cpk_<prefix>_<secret>`, SHA-256 stored, optional expiry (≤ 1 year), revocable, `last_used_at` recorded to the minute. A key is bound to one org's URL space, acts as its creating admin (and dies if that admin leaves), and is capped at viewer/member in the API and again in the database through the `cp_max_role` claim, which only the API can set (Supabase-signed JWTs cannot carry it). All failure cases return the same 401.
- **Public status pages** (Phase 5): served by `app.get_public_status`, a whitelist of display names, states, daily uptime, public incident updates and public maintenance. Tested to contain no URL, host, internal name, cause, status code, timing, private note, email or UUID (pgTAP, API and Playwright).
- Argon2id: not applicable for user passwords (Supabase Auth hashes them). High-entropy machine tokens (agent, API key, heartbeat, invite) are random 256-bit values stored as SHA-256, which is the right tool for non-guessable secrets.

## 5. Secrets

- Worker secrets via `wrangler secret`: `SUPABASE_JWKS_URL`, `DATA_ENCRYPTION_KEYS` (versioned), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `CF_ANALYTICS_TOKEN` (read-only).
- Notification configs and monitor headers encrypted with AES-256-GCM (WebCrypto), random 96-bit nonce, `key_version` column for rotation, associated data = `org_id:row_id`.
- Never logged: the logger has a deny-list redactor (`authorization`, `cookie`, `token`, `secret`, `webhook`, `password`, `key`) and channel configs are never included in log objects. API returns masked values only (`https://discord.com/api/webhooks/…/••••`).
- Discord webhook URLs must match `https://discord.com/api/webhooks/<id>/<token>` (or `discordapp.com`), so notifications are not an SSRF route.
- Repository: `.env.example` only; gitleaks in CI; GitHub secret scanning and push protection on.
- Backups encrypted with `age` before upload.

## 6. Input, output and HTTP hardening

- Zod validation at every boundary with explicit max sizes; request body limit 64 KiB (agent batches 256 KiB).
- SQL: parameterised queries only, no string-built SQL; RLS as a second wall.
- CORS: API allows only the Pages origin(s); agent and heartbeat routes need no CORS.
- Security headers on Pages via `_headers`; API sets `Cache-Control: no-store` on authenticated responses.
- Rate limits (Workers Rate Limiting binding, keyed by user id or IP): auth-sensitive routes 10/min, writes 60/min, reads 120/min, agent 1 per 4 min per token, heartbeat 1 per 4 min per monitor, public status 60/min per IP.
- Errors: RFC 9457 problem JSON with a correlation id, no stack traces.

## 7. Audit logging

Append-only `audit_logs` (insert via `SECURITY DEFINER` function, no update/delete grants except retention job): sign-in-related org events, membership and role changes, invitations, API keys and agent tokens created/revoked, monitors created/deleted/paused, channels changed, status page published, domain verification changes, settings changes. IPs are stored as salted hashes. Viewable by owners and admins.

## 8. Go agent

- HTTPS only, certificate verification on, no option to disable it.
- No remote command execution, no file collection, no process arguments, no environment variables.
- Token revocable from the UI; revoked tokens get 401 and the agent backs off to hourly attempts.
- Binaries built reproducibly in CI with checksums published next to each release.

## 9. AI (optional, local Ollama)

- Off by default; settings are per browser (`localStorage`). The browser calls Ollama on `http://localhost:11434` or `http://127.0.0.1:11434` only: the address is validated as loopback on load and again on every call, and the CSP `connect-src` allows exactly those two origins. No CloudPulse server is involved.
- The prompt is built from an allow-list of incident fields (title, monitor name, severity, status, detected cause, times, timeline notes). Emails, assignees, monitor URLs and settings, ids, headers and bodies are never inputs. Every free-text value goes through `redact()` (URLs, query strings, hosts, IPs, emails, header-style secrets, bearer tokens, JWTs, `cpk_`/`cpa_` keys, long opaque strings). Unit tests assert a list of secret strings never appears in the prompt.
- The user sees the exact redacted text before sending. Output is labelled as generated by a local model and is never stored or published.
- Details: `docs/AI_ASSISTANT.md`.

## 9a. Reports and CSV
- `app.get_monthly_report` requires viewer role in the org (cross-tenant tested); responses are `Cache-Control: private, no-store`.
- CSV cells that start with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'` (formula injection), and quoted per RFC 4180.

## 9b. Marketing site
- Prerendered static HTML, no third-party scripts, fonts or analytics. The same CSP and headers as the app.
- Legal pages are drafts, marked `noindex` and labelled as not reviewed by a lawyer.

## 10. Supply chain and CI

Dependabot (npm, Go modules, Actions), `pnpm audit --prod`, `govulncheck`, CodeQL (JS/TS and Go), gitleaks, Actions pinned to commit SHAs, `permissions: read-all` by default, deployment environment protected by required reviewer.

## 11. Risk register

| # | Risk | Likelihood | Impact | Mitigation | Residual |
|---|---|---|---|---|---|
| R1 | SSRF / DNS rebinding via `fetch` | Medium | Medium | §3.4 controls 1–8, canary test | Rebinding of a *verified* domain by its own owner could aim checks at Cloudflare-internal or loopback hosts if Cloudflare permits it; response content is never returned. Accepted and documented. |
| R2 | Platform used to flood/scan third parties | Medium | High (account suspension) | Verification, 5-min interval, global caps, GET/HEAD only, kill switch | Low |
| R3 | Cross-tenant leak | Low | High | RLS forced + app checks + pgTAP/API tests | Low |
| R4 | XSS steals session | Low | High | Strict CSP, no raw HTML, sanitizer | Low–medium (ADR-006) |
| R5 | Notification secret leak | Low | Medium | Encryption, redaction, masking | Low |
| R6 | Quota exhaustion denies service | Medium | Medium | Budgets, degraded mode, fail-closed | Medium; documented on status page |
| R7 | Supabase project paused or lost; no provider backups | Low | High | Active cron; encrypted nightly dump; restore drill in Phase 3 | Low–medium |
| R8 | Agent token theft on a host | Low | Low | Hashed, revocable, scope limited to metric ingest for one agent | Low |
| R9 | Abuse of heartbeat/status endpoints to burn quota | Medium | Medium | Rate limits, budget caps, stale serving | Medium |
| R10 | Compromised CI or dependency | Low | High | SHA-pinned actions, scanning, protected deploy environment | Low–medium |
