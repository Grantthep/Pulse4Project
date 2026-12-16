import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inject } from 'vitest';
import { createWorkerDb, type WorkerDb } from '../src/db';
import { dispatch, mapLimit } from '../src/dispatch';

let admin: postgres.Sql;
let db: WorkerDb;
let org: string;

async function asUser<T>(uid: string, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return (await admin.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: 'authenticated' })}, true)`;
    await tx.unsafe('set local role authenticated');
    return fn(tx);
  })) as T;
}

let uid: string;
beforeAll(async () => {
  admin = postgres(inject('adminDatabaseUrl'), { max: 1, onnotice: () => {} });
  db = createWorkerDb(inject('workerDatabaseUrl'));
  const [u] = await admin<
    { id: string }[]
  >`insert into auth.users (email) values ('owner@mysite.com') returning id`;
  uid = u!.id;
  org = await asUser(uid, async (tx) => {
    const [o] = await tx<{ id: string }[]>`select app.create_organization('Site', 'site') as id`;
    const [d] = await tx<
      { id: string }[]
    >`select id from app.create_domain(${o!.id}, 'mysite.com', 'dns_txt')`;
    await tx`select app.record_domain_check(${o!.id}, ${d!.id}, true, null)`;
    return o!.id;
  });
});

afterAll(async () => {
  await db.close();
  await admin.end();
});

beforeEach(async () => {
  await admin`delete from public.monitors`;
});

async function createMonitor(
  spec: Record<string, unknown>,
): Promise<{ id: string; heartbeat_token: string | null }> {
  return asUser(uid, async (tx) => {
    const [m] = await tx<
      { id: string; heartbeat_token: string | null }[]
    >`select * from app.create_monitor(${org}, ${tx.json(spec as never)})`;
    return m!;
  });
}

const fakeFetch = (handler: (url: string) => Response | Promise<Response>) =>
  vi.fn(async (input: RequestInfo | URL) => handler(String(input))) as unknown as typeof fetch;

describe('dispatch against Postgres', () => {
  it('claims due checks, runs them and stores results', async () => {
    const up = await createMonitor({
      name: 'up',
      type: 'http',
      url: 'https://www.mysite.com/',
      host: 'www.mysite.com',
      failure_threshold: 1,
    });
    const down = await createMonitor({
      name: 'down',
      type: 'http',
      url: 'https://api.mysite.com/',
      host: 'api.mysite.com',
      failure_threshold: 1,
    });
    const f = fakeFetch((url) => new Response('', { status: url.includes('api.') ? 500 : 200 }));
    const run = await dispatch(db, {
      shard: 0,
      maxChecks: 10,
      concurrency: 5,
      runner: 't1',
      cron: '* * * * *',
      fetch: f,
    });
    expect(run).toMatchObject({ claimed: 2, completed: 2, subrequests: 2, errors: 0 });

    const rows = await admin<
      { id: string; state: string; last_status_code: number }[]
    >`select id, state::text, last_status_code from public.monitors order by name`;
    expect(rows.find((r) => r.id === down.id)).toMatchObject({
      state: 'down',
      last_status_code: 500,
    });
    expect(rows.find((r) => r.id === up.id)).toMatchObject({ state: 'up', last_status_code: 200 });
    const [runs] = await admin<
      { n: number }[]
    >`select count(*)::int as n from public.worker_runs where worker = 't1'`;
    expect(runs!.n).toBe(1);

    // Nothing is due any more.
    const again = await dispatch(db, {
      shard: 0,
      maxChecks: 10,
      concurrency: 5,
      runner: 't2',
      cron: '* * * * *',
      fetch: f,
    });
    expect(again.claimed).toBe(0);
  });

  it('respects maxChecks and leaves the rest for the next tick', async () => {
    for (let i = 0; i < 4; i++)
      await createMonitor({
        name: `m${i}`,
        type: 'http',
        url: `https://mysite.com/${i}`,
        host: 'mysite.com',
      });
    const f = fakeFetch(() => new Response('ok'));
    const run = await dispatch(db, {
      shard: 0,
      maxChecks: 3,
      concurrency: 2,
      runner: 't3',
      cron: 'c',
      fetch: f,
    });
    expect(run.claimed).toBe(3);
    const next = await dispatch(db, {
      shard: 0,
      maxChecks: 3,
      concurrency: 2,
      runner: 't4',
      cron: 'c',
      fetch: f,
    });
    expect(next.claimed).toBe(1);
  });

  it('two overlapping runs never claim the same monitor', async () => {
    for (let i = 0; i < 5; i++)
      await createMonitor({
        name: `p${i}`,
        type: 'http',
        url: `https://mysite.com/${i}`,
        host: 'mysite.com',
      });
    const db2 = createWorkerDb(inject('workerDatabaseUrl'));
    const [a, b] = await Promise.all([db.claim(5, 0, 'a'), db2.claim(5, 0, 'b')]);
    await db2.close();
    const ids = [...a, ...b].map((c) => c.monitor_id);
    expect(ids.length).toBe(5);
    expect(new Set(ids).size).toBe(5);
  });

  it('marks a monitor down when its domain is no longer verified, without fetching', async () => {
    const m = await createMonitor({
      name: 'unv',
      type: 'http',
      url: 'https://mysite.com/',
      host: 'mysite.com',
      failure_threshold: 1,
    });
    await admin`update public.verified_domains set status = 'failed'`;
    const f = fakeFetch(() => new Response('ok'));
    await dispatch(db, {
      shard: 0,
      maxChecks: 5,
      concurrency: 1,
      runner: 't5',
      cron: 'c',
      fetch: f,
    });
    await admin`update public.verified_domains set status = 'verified'`;
    expect(f).not.toHaveBeenCalled();
    const [r] = await admin<
      { error_category: number }[]
    >`select error_category from public.check_results where monitor_id = ${m.id}`;
    expect(r!.error_category).toBe(13);
  });

  it('evaluates heartbeats', async () => {
    const m = await createMonitor({
      name: 'hb',
      type: 'heartbeat',
      interval_s: 300,
      failure_threshold: 1,
    });
    await admin`update public.monitors set next_run_at = now() - interval '1 second' where id = ${m.id}`;
    const f = fakeFetch(() => new Response('ok'));
    await dispatch(db, {
      shard: 0,
      maxChecks: 5,
      concurrency: 1,
      runner: 't6',
      cron: 'c',
      fetch: f,
    });
    const [r] = await admin<
      { state: string }[]
    >`select state::text from public.monitors where id = ${m.id}`;
    expect(r!.state).toBe('down');
    expect(f).not.toHaveBeenCalled();
  });

  it('records a run even when the database call fails', async () => {
    const broken: WorkerDb = {
      claim: () => Promise.reject(new Error('connection refused')),
      complete: () => Promise.resolve(0),
      recordRun: vi.fn(() => Promise.resolve()),
      claimDeliveries: () => Promise.resolve([]),
      completeDeliveries: () => Promise.resolve(0),
      runMaintenance: () => Promise.resolve({}),
      checkAgentsOffline: () => Promise.resolve(0),
      close: () => Promise.resolve(),
    };
    const run = await dispatch(broken, {
      shard: 0,
      maxChecks: 5,
      concurrency: 1,
      runner: 'x',
      cron: 'c',
      fetch: fakeFetch(() => new Response()),
    });
    expect(run.errors).toBe(1);
    expect(broken.recordRun).toHaveBeenCalledOnce();
  });

  it('the worker role cannot read tables directly', async () => {
    const sql = postgres(inject('workerDatabaseUrl'), { max: 1, onnotice: () => {} });
    await expect(sql`select * from public.monitors`).rejects.toThrow(/permission denied/);
    await expect(sql`select * from public.profiles`).rejects.toThrow(/permission denied/);
    await sql.end();
  });
});

describe('mapLimit', () => {
  it('never exceeds the concurrency limit', async () => {
    let active = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBe(3);
  });
});
