# CloudPulse product requirements (zero-budget edition)

Status: proposed, Phase 0. Owner: Grant. Supersedes the master plan wherever they conflict; see [ARCHITECTURE.md §1](ARCHITECTURE.md#1-what-changed-from-the-master-plan).

## 1. Product summary

CloudPulse is an uptime and infrastructure monitoring SaaS for developers and small teams. It checks websites and APIs every 5 minutes, records availability and response time, opens and resolves incidents automatically, alerts on Discord and Telegram, collects CPU, memory and disk metrics from a lightweight Go agent, and publishes public status pages. It runs at **$0 per month** on Cloudflare and Supabase free plans, with every limit derived from verified quotas ([FREE_TIER_BUDGET.md](FREE_TIER_BUDGET.md)).

It is also a portfolio project: the repository must show professional engineering (tests, security model, measured numbers, honest limitations) and a product real beta users can rely on.

## 2. Goals and non-goals

Goals
1. Real monitoring of real endpoints with no fabricated data.
2. Strong tenant isolation and SSRF controls that are explained, not assumed.
3. Graceful behaviour at free-tier limits, never silent paid fallbacks.
4. A polished, accessible UI and a credible marketing site.
5. Clean migration path to paid infrastructure later.

Non-goals (this release)
- Payments, paid plans, Stripe.
- Email, Slack and generic webhook notifications.
- TCP, DNS and SSL-expiry monitors; monitoring private networks from the cloud.
- Sub-5-minute intervals, multi-region consensus checks.
- Hosted AI; server-side LLM calls.
- Guaranteed uptime claims or SLAs.

## 3. Users and personas

| Persona | Need |
|---|---|
| Solo developer | Know within minutes when a side project or API goes down; get a Telegram ping. |
| Startup team (2–5) | Shared monitors, incident timeline, a public status page for customers. |
| Ops-minded student / interviewer | Inspect a well-engineered codebase and a working live demo. |

## 4. Beta constraints (from the budget)

20 invite-only users; 5 monitors per org; 50 active monitors globally at launch (100 after the Phase 2 gate); 5-minute minimum interval; 7 days raw and 30 days hourly history; 20 agents globally (1 per user in beta); agent uploads every 5 minutes.

## 5. MVP scope

The MVP is Phases 1–3 of [ROADMAP.md](ROADMAP.md): a beta user can sign up via invite, create an org, verify a domain, add HTTP/keyword monitors, see a live dashboard computed from real checks, get Discord/Telegram alerts when a monitor goes down and recovers, and see incidents with a timeline. Heartbeat monitors are included. Agents, status pages and the full marketing site follow in Phases 4–6 but are required before public launch (Phase 7).

## 6. Functional requirements

Priority: **M** = MVP, **L** = required for launch, **F** = future.

### 6.1 Accounts and organizations
| ID | Requirement | P |
|---|---|---|
| A1 | Sign up with email + password (email confirmation) or GitHub OAuth; sign in/out; password reset. | M |
| A2 | Invite-only beta: one-time invite links; global user cap enforced. | M |
| A3 | Create orgs; switch between orgs; roles Owner/Admin/Member/Viewer with the matrix in API.md. | M |
| A4 | Invite members by link; revoke invites; change roles; last owner protected. | M |
| A5 | Audit log of security-relevant actions, viewable by admins. | M |
| A6 | Org API keys with scopes, hashing, expiry, revocation. | F (Phase 5) |
| A7 | Google OAuth. | F |

### 6.2 Domains and monitors
| ID | Requirement | P |
|---|---|---|
| M1 | Verify domain ownership by DNS TXT or HTTP file before any HTTP monitor can target it; re-verify weekly. | M |
| M2 | Create, edit, pause, resume, delete HTTP/HTTPS and REST API monitors (GET/HEAD, expected status ranges, allow-listed custom headers, timeout ≤ 10 s, thresholds). | M |
| M3 | Keyword present/absent check on the first 64 KiB. | M |
| M4 | Heartbeat monitors with secret ping URL. | M |
| M5 | Store per-check: timestamp, response time, status code, availability, error category, Cloudflare colo. DNS/connect timings recorded as unavailable for cloud checks. | M |
| M6 | Automatic down/recovery detection with failure and recovery thresholds; degraded state on latency threshold. | M |
| M7 | Server-side plan and global limits with clear messages. | M |
| M8 | TCP, DNS, SSL-expiry, private-network checks via the user's own agent. | F |

### 6.3 Dashboard
| ID | Requirement | P |
|---|---|---|
| D1 | Totals by state, overall uptime %, average response time, active incidents, recent alerts, recent activity, all computed from stored data. | M |
| D2 | Uptime history and response-time charts (24 h raw, 7/30 d hourly), filter by monitor, status, range. | M |
| D3 | Infrastructure health panel (agents). | L |
| D4 | Near-real-time refresh (60 s polling, paused when tab hidden). | M |

### 6.4 Incidents
| ID | Requirement | P |
|---|---|---|
| I1 | Auto-open on threshold, one open incident per monitor, auto-resolve on recovery, duration computed. | M |
| I2 | Statuses Investigating/Identified/Monitoring/Resolved; severity; assignee; acknowledge; notes; timeline. | M |
| I3 | Postmortem (markdown, sanitised). | L |
| I4 | Maintenance windows suppress incidents/alerts. | L |

### 6.5 Notifications
| ID | Requirement | P |
|---|---|---|
| N1 | Discord webhook and Telegram bot channels; test message. | M |
| N2 | Rules: down, up, latency high; for agents: CPU, memory, disk, agent offline. | M (monitor), L (agent) |
| N3 | Deduplication, 15-min cooldown, retry with backoff, delivery history, failure state. | M |
| N4 | In-app notification list. | L |
| N5 | Secrets encrypted, masked, never logged. | M |

### 6.6 Server agent
| ID | Requirement | P |
|---|---|---|
| G1 | Go agent for Windows and Linux: CPU, RAM, disk, network throughput, uptime, hostname, OS. | L |
| G2 | Revocable token, HTTPS, configurable sampling, batched upload with retry and bounded buffer, self-health report. | L |
| G3 | Install docs, binaries on GitHub Releases with checksums. | L |
| G4 | Live charts per agent. | L |

### 6.7 Status pages
| ID | Requirement | P |
|---|---|---|
| S1 | Create status page with slug, title, accent colour; choose components explicitly. | L |
| S2 | Overall status, component status, daily uptime bars, public incident updates, maintenance. | L |
| S3 | No private data: no URLs, headers, error details or unselected monitors (tested). | L |

### 6.8 Marketing and docs site
| ID | Requirement | P |
|---|---|---|
| W1 | Landing, features, interactive product preview (clearly labelled demo data), pricing (beta: free, future plans marked "planned"), about, docs, FAQ, contact (mailto or GitHub issues; no paid form service), login/register, privacy and terms drafts, public status page of CloudPulse itself. | L |
| W2 | SEO metadata, Open Graph, sitemap, robots.txt, prerendered HTML. | L |

### 6.9 AI (optional)
| ID | Requirement | P |
|---|---|---|
| AI1 | Opt-in local Ollama from the browser: incident summary, possible causes, troubleshooting steps, draft postmortem, latency explanation; labelled as suggestions; redacted input. Platform fully works without it. | F (Phase 6) |

### 6.10 Plans and usage
| ID | Requirement | P |
|---|---|---|
| P1 | Plan entitlements table (Beta active; Free/Pro/Business defined as future targets from the master plan). | M |
| P2 | Usage page per org. | L |
| P3 | Billing provider interface with `none` implementation; no simulated payments. | L |

## 7. Non-functional requirements

| Area | Requirement |
|---|---|
| Cost | $0/month; no payment method on provider accounts. |
| Freshness | A monitor that goes down is detected within `interval × failure_threshold + 1 min` (11 min at defaults) — target, measured in Phase 3. |
| Alert latency | Notification sent within 2 cron runs of incident open (target, measured). |
| Accuracy | No fabricated data; gaps shown as "no data", not as downtime or uptime. |
| Security | SECURITY.md controls; OWASP ASVS L1 as checklist. |
| Accessibility | WCAG 2.2 AA targets: keyboard navigation, focus rings, contrast, labelled forms, reduced motion. |
| UX | Dark and light themes, navy/charcoal/white/electric-blue palette, green/amber/red statuses, collapsible sidebar, skeletons, toasts, empty states, responsive. |
| Performance | API p95 < 300 ms for dashboard summary at beta scale (measured, not promised); dispatcher CPU ≤ 10 ms per run. |
| Observability | JSON logs with request id, `worker_runs`, quota snapshots, health/readiness endpoints. |
| Portability | Interfaces for DB, scheduler, runner, notifier, billing, AI. |

## 8. Success metrics for the beta

- 10+ active beta users with at least one real monitor each.
- 0 cross-tenant leaks in tests and in review.
- Dispatcher success rate ≥ 99 % of scheduled checks recorded (measured from `worker_runs` vs expected).
- Stayed within every free quota for 30 consecutive days with recorded snapshots.

## 9. Open questions for Grant

1. Public GitHub repository (unlimited Actions minutes, portfolio-visible) — recommended — or private?
2. Accept "invite-only" for beta sign-up given the 2-emails-per-hour Supabase limit?
3. Accept domain verification as a hard requirement for HTTP monitors (no "monitor any URL")?
