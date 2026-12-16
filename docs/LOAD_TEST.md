# Load testing (local only)

AGENTS.md rule 8: never load test production. `tests/load/run.ts` refuses any host other than
this machine (`assertLocal`, unit-tested in `tests/load/guard.test.ts`).

## What it does
1. Builds a throwaway database `cloudpulse_load` on local Postgres with every migration.
2. Starts the real API Worker with `wrangler dev` (workerd) on `127.0.0.1:8791`.
3. Seeds `LOAD_USERS` users (default 20, the beta size), one org and one monitor each, 7 days of
   5-minute check results per monitor, and a published status page.
4. Runs four scenarios with `LOAD_CONCURRENCY` (default 10) parallel clients and prints p50, p95
   and p99 latency, throughput and status codes. Per-user request counts stay under the API rate
   limits so the numbers measure the stack, not the limiter.

## Run
```bash
service postgresql start          # or any local Postgres 16 with postgres/postgres
pnpm --filter @cloudpulse/load load
```

## Results (2026-12-16, this build environment, not Cloudflare)
Local workerd and local Postgres 16 on the same container; 20 users, 40,340 check results,
10 concurrent clients.

| Scenario | Requests | req/s | p50 ms | p95 ms | p99 ms | Statuses |
|---|---|---|---|---|---|---|
| GET /healthz | 500 | 349.9 | 24.2 | 67.3 | 112.8 | 200 × 500 |
| GET monitors list | 1000 | 120.3 | 82.1 | 108.9 | 122.4 | 200 × 1000 |
| GET 7-day chart series | 1000 | 102.7 | 95.4 | 126.7 | 144.0 | 200 × 1000 |
| GET public status page | 100 | 305.2 | 27.3 | 74.9 | 76.7 | 200 × 100 |

What this shows: with the beta's data volume, the heaviest dashboard query (7-day series) stays
under 150 ms at p99 locally, and the status page cache keeps public traffic off the database.
What it does not show: Cloudflare edge latency, Hyperdrive pooling, Supabase Nano compute, or the
10 ms CPU limit (workerd in dev mode does not enforce it). Re-measure on the deployment with light,
real traffic only, never a load test.
