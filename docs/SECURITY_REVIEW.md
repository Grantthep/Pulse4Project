# Security review (Phase 7)

Date: 2026-12-16. Scope: everything on `phase-7-launch` (web app, API Worker, monitor Worker,
database, Go agent, CI). Method: walk through OWASP ASVS 5.0 Level 1 by chapter, check each item
against the code and tests, fix what fails, and record what can only be checked on a real
deployment. This is a self-review by the builder, not an independent audit.

## Findings fixed in this phase

| ID | Finding | Severity | Fix | Test |
|---|---|---|---|---|
| F-1 | Failed API key attempts were not rate limited: authentication ran before the rate-limit middleware, and every attempt cost a database query (quota burn; guessing itself is infeasible with 256-bit secrets). | Medium | Per-IP limit (`read` class, 120/min) before the key lookup. | `services/api/test/security-review.test.ts` |
| F-2 | Supabase JWKS verification did not pin algorithms (jose derives them from the key, so not exploitable, but ASVS asks for an explicit allow-list). | Low | `algorithms: ['ES256', 'RS256']` for JWKS; HS256 only for the local stack. | same file (`alg: none` refused) |
| F-3 | Password rules used composition requirements and a 10-character minimum; ASVS 5.0 V6.2 asks for length without composition rules. | Low | 12–128 characters, no composition rules, in the web form and `config.jsonc`. **The production Supabase project must be set the same way** (checklist). | web tests |
| F-4 | Status text colors were below WCAG AA contrast (not a security issue; found in the same pass). | Low | Theme variables (Phase 6). | axe in Playwright |

`pnpm audit` (all workspaces, including dev dependencies): no known vulnerabilities on 2026-12-16.
Go: `govulncheck` runs in CI (`ci.yml`, v1.11.0); it could not run here because vuln.go.dev is not
reachable from this environment.

## ASVS 5.0 Level 1 walk-through

| Chapter | Status | Evidence |
|---|---|---|
| V1 Encoding and sanitization | Pass | Parameterised SQL only (`postgres` tagged templates; `format()` with `%L` in maintenance). React escapes output; no `dangerouslySetInnerHTML`. Telegram HTML escaped (`notify.ts`). CSV formula injection neutralised (`reports.ts`). |
| V2 Validation and business logic | Pass | Zod at every API boundary (OpenAPI routes), database `check` constraints, limits enforced in SQL (`private.plan_limit`). Business limits tested in pgTAP `04_beta_limits.sql`, `08_saas.sql`. |
| V3 Web frontend security | Pass | Strict CSP without inline scripts (`_headers`, `theme-init.js` external), HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors 'none'`, COOP. No third-party scripts. |
| V4 API and web service | Pass | CORS allow-list (`ALLOWED_ORIGINS`), `Cache-Control: no-store` on `/v1`, body limits on ingest, RFC 9457 errors without stack traces (CodeQL fix in Phase 3). |
| V5 File handling | N/A | No uploads. |
| V6 Authentication | Pass after F-3 | Supabase Auth; 12-character minimum; rate limits on auth endpoints (Supabase) and sensitive API routes; machine tokens are 256-bit random values stored as SHA-256. |
| V7 Session management | Pass (provider) | Supabase sessions: 1 h access tokens, refresh rotation (`config.jsonc`). Sign-out clears the client and query cache. Tokens are kept in `localStorage` (supabase-js default); XSS exposure is reduced by the CSP (accepted, ADR-006). |
| V8 Authorization | Pass | RLS enabled and forced on every table (`01_rls_coverage.sql` guards new tables), writes only through `security definer` functions with role checks, cross-tenant tests for every tenant table, API keys capped by role in the API and the database. |
| V9 Self-contained tokens | Pass after F-2 | Issuer, audience, expiry and algorithm checked; `role` must be `authenticated`. |
| V10 OAuth/OIDC | N/A in beta | GitHub OAuth is optional and handled by Supabase. |
| V11 Cryptography | Pass | AES-256-GCM for webhook secrets with random IVs (`packages/core/src/crypto.ts`), `crypto.getRandomValues` for tokens, SHA-256 for high-entropy tokens. |
| V12 Secure communication | Pass (provider) | HTTPS-only on Cloudflare; HSTS header; database over TLS via Hyperdrive. Verify on deployment. |
| V13 Configuration | Pass | No secrets in git (gitleaks in CI and locally), `.env.example` only, secrets via `wrangler secret` and GitHub environment secrets; deploy only through a protected environment. |
| V14 Data protection | Pass | No PII in logs (redacting logger), masked webhook URLs, public status payload whitelisted and privacy-tested, retention jobs, AI assistant redaction. |
| V15 Secure coding and architecture | Pass | SHA-pinned actions, CodeQL, dependency audit, URL policy as the single outbound path (`packages/core`), SSRF analysis in SECURITY.md §3. |
| V16 Logging and error handling | Pass | JSON logs with request ids; audit log for every org change; generic 500 messages. |
| V17 WebRTC | N/A | |

## Accepted risks (unchanged, see SECURITY.md §11)
- R1 DNS rebinding by the owner of a verified domain.
- Access tokens in `localStorage` (supabase-js default).
- No provider backups on Supabase Free; our encrypted nightly dump is the backup.
- Prerendered marketing HTML includes a few `style` attributes that the CSP blocks until React
  renders (cosmetic only: status page accent border and bar widths on the demo page).

## Needs checking on the real deployment
- Supabase Auth settings match `config.jsonc` (password length 12, no composition rules, email
  confirmations, redirect URLs limited to the site).
- Response headers on Pages and the API (run `curl -I`), HSTS, CSP.
- Workers rate limiting actually applies (wrangler dev only simulates it).
- RLS on the production database: run `supabase test db` against a staging copy, never production data.
