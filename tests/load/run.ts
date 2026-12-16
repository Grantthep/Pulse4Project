/**
 * Local-only load test (AGENTS.md rule 8: never load test production).
 *
 * Starts the real API Worker under `wrangler dev` (workerd) against a throwaway local Postgres
 * database, seeds users, orgs, monitors, a published status page and check results, then drives
 * four scenarios and prints latency percentiles. Results describe this machine, not Cloudflare.
 *
 * Usage: pnpm --filter @cloudpulse/load load      (needs local Postgres; see docs/SETUP.md)
 * Env:   LOAD_USERS (default 20), LOAD_CONCURRENCY (default 10), TEST_DATABASE_ADMIN_URL
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { SignJWT } from 'jose';
import postgres from 'postgres';
import { buildTestDb, withCredentials } from '../../packages/db/test/build-test-db.ts';

const ADMIN_URL =
  process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const DB_NAME = 'cloudpulse_load';
const PORT = 8791;
const BASE = `http://127.0.0.1:${PORT}`;
const AUTH_URL = 'http://localhost:54398';
const JWT_SECRET = 'load-test-only-jwt-secret-at-least-32-characters';
const USERS = Number(process.env.LOAD_USERS ?? 20);
const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY ?? 10);

/** Hard guard: refuse anything that is not this machine. */
export function assertLocal(url: string) {
  const host = new URL(url).hostname;
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
    throw new Error(`Refusing to load test ${host}: load tests run against wrangler dev only.`);
  }
}

interface Result {
  status: number;
  ms: number;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)]!;
}

async function timed(url: string, init: RequestInit = {}): Promise<Result> {
  assertLocal(url);
  const t = performance.now();
  const res = await fetch(url, init);
  await res.arrayBuffer();
  return { status: res.status, ms: performance.now() - t };
}

async function scenario(name: string, jobs: (() => Promise<Result>)[]) {
  const results: Result[] = [];
  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++]!;
        results.push(await job());
      }
    }),
  );
  const seconds = (performance.now() - started) / 1000;
  const ms = results.map((r) => r.ms).sort((a, b) => a - b);
  const byStatus: Record<number, number> = {};
  for (const r of results) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  const row = {
    scenario: name,
    requests: results.length,
    'req/s': +(results.length / seconds).toFixed(1),
    p50_ms: +percentile(ms, 50).toFixed(1),
    p95_ms: +percentile(ms, 95).toFixed(1),
    p99_ms: +percentile(ms, 99).toFixed(1),
    statuses: JSON.stringify(byStatus),
  };
  console.log(JSON.stringify(row));
  return row;
}

async function waitFor(url: string, child: ChildProcess) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error('wrangler dev exited early');
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('wrangler dev did not start in 120 s');
}

async function main() {
  assertLocal(BASE);
  const dbUrl = await buildTestDb(DB_NAME, ADMIN_URL, {
    cloudpulse_api: 'api-load-only',
    cloudpulse_worker: 'worker-load-only',
  });
  const sql = postgres(dbUrl, { max: 2, onnotice: () => {} });

  const vars = {
    DATABASE_URL: withCredentials(dbUrl, 'cloudpulse_api', 'api-load-only'),
    SUPABASE_URL: AUTH_URL,
    SUPABASE_JWT_SECRET: JWT_SECRET,
    ALLOWED_ORIGINS: 'http://localhost:5173',
    APP_ORIGIN: 'http://localhost:5173',
    CHANNEL_SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
  };
  const wrangler = spawn(
    'pnpm',
    [
      '--filter',
      '@cloudpulse/api',
      'exec',
      'wrangler',
      'dev',
      '--port',
      String(PORT),
      '--ip',
      '127.0.0.1',
      ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
    ],
    {
      cwd: join(import.meta.dirname, '../..'),
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
      stdio: 'ignore',
    },
  );
  try {
    await waitFor(`${BASE}/healthz`, wrangler);
    const issuer = `${AUTH_URL}/auth/v1`;
    const users: { token: string; org: string; monitor: string }[] = [];
    for (let i = 0; i < USERS; i++) {
      const [u] = await sql<{ id: string }[]>`
        insert into auth.users (email) values (${`load-${i}@cloudpulse.test`}) returning id`;
      const token = await new SignJWT({ role: 'authenticated', email: `load-${i}@cloudpulse.test` })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(u!.id)
        .setIssuer(issuer)
        .setAudience('authenticated')
        .setExpirationTime('1h')
        .sign(new TextEncoder().encode(JWT_SECRET));
      const org = await fetch(`${BASE}/v1/orgs`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: `Load ${i}`, slug: `load-org-${i}` }),
      }).then((r) => r.json() as Promise<{ id: string }>);
      await sql`
        insert into public.verified_domains (org_id, domain, method, token, status, verified_at)
        values (${org.id}, ${`load${i}-cloudpulse.net`}, 'dns_txt', ${`cp-verify=${String(i).padStart(32, '0')}`}, 'verified', now())`;
      const monitor = await fetch(`${BASE}/v1/orgs/${org.id}/monitors`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'http',
          name: 'Site',
          url: `https://www.load${i}-cloudpulse.net/`,
        }),
      }).then((r) => r.json() as Promise<{ monitor: { id: string } }>);
      if (!monitor.monitor) throw new Error(`monitor create failed: ${JSON.stringify(monitor)}`);
      users.push({ token, org: org.id, monitor: monitor.monitor.id });
    }
    // 7 days of 5-minute results for every monitor (what the dashboard reads).
    await sql`
      insert into public.check_results (monitor_id, scheduled_for, checked_at, ok, status_code, response_ms)
      select m.id, g, g, random() > 0.01, 200, (100 + random() * 300)::int
      from public.monitors m, generate_series(now() - interval '7 days', now(), interval '5 minutes') g`;
    const first = users[0]!;
    const page = await fetch(`${BASE}/v1/orgs/${first.org}/status-pages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${first.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'load-status', title: 'Load', published: true }),
    }).then((r) => r.json() as Promise<{ id: string }>);
    await fetch(`${BASE}/v1/orgs/${first.org}/status-pages/${page.id}/components`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${first.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        components: [{ monitor_id: first.monitor, display_name: 'Website' }],
      }),
    });
    const [counted] = await sql<
      { n: number }[]
    >`select count(*)::int as n from public.check_results`;
    const n = counted!.n;
    console.log(JSON.stringify({ seeded: { users: USERS, check_results: n } }));

    // Per-user request counts stay under the 120/min read limit so results measure the stack.
    const PER_USER = 50;
    const authed = (path: (u: (typeof users)[0]) => string) =>
      users.flatMap((u) =>
        Array.from(
          { length: PER_USER },
          () => () =>
            timed(`${BASE}${path(u)}`, { headers: { authorization: `Bearer ${u.token}` } }),
        ),
      );
    const rows = [];
    rows.push(
      await scenario(
        'GET /healthz',
        Array.from({ length: 500 }, () => () => timed(`${BASE}/healthz`)),
      ),
    );
    rows.push(
      await scenario(
        'GET monitors list',
        authed((u) => `/v1/orgs/${u.org}/monitors`),
      ),
    );
    rows.push(
      await scenario(
        'GET 7-day chart series',
        authed((u) => `/v1/orgs/${u.org}/monitors/${u.monitor}/series?range=7d`),
      ),
    );
    rows.push(
      await scenario(
        'GET public status page',
        Array.from({ length: 100 }, () => () => timed(`${BASE}/v1/public/status/load-status`)),
      ),
    );
    console.log('\n| Scenario | Requests | req/s | p50 ms | p95 ms | p99 ms | Statuses |');
    console.log('|---|---|---|---|---|---|---|');
    for (const r of rows)
      console.log(
        `| ${r.scenario} | ${r.requests} | ${r['req/s']} | ${r.p50_ms} | ${r.p95_ms} | ${r.p99_ms} | ${r.statuses} |`,
      );
  } finally {
    wrangler.kill('SIGTERM');
    await sql.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
