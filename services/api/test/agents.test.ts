import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import { adminSql, call, createUser, makeApp, uniqueSlug, type TestUser } from './helpers';

const { app, db, logs } = makeApp();
let sql: postgres.Sql;
let owner: TestUser;
let outsider: TestUser;
let orgId: string;
let agentId: string;
let token: string;

const sample = (minsAgo: number, cpu = 12.5) => ({
  ts: new Date(Date.now() - minsAgo * 60_000).toISOString(),
  cpu_pct: cpu,
  mem_pct: 41,
  mem_used_bytes: 1_000_000,
  disk_pct: 55,
  net_rx_bps: 100,
  net_tx_bps: 50,
  uptime_s: 3600,
});
const batch = (samples: unknown[]) => ({
  agent: {
    version: '0.4.0',
    hostname: 'web-1',
    os: 'linux',
    arch: 'amd64',
    health: { buffered: samples.length, dropped: 0 },
  },
  samples,
});
const upload = (body: unknown, auth = `Agent ${token}`) =>
  call(app, 'POST', '/agent/metrics', { body, headers: { authorization: auth } });
const resetRateLimit = () =>
  sql`update public.agents set last_upload_at = null where id = ${agentId}`;

beforeAll(async () => {
  sql = adminSql();
  owner = await createUser(sql, 'ag-owner');
  outsider = await createUser(sql, 'ag-outsider');
  orgId = (
    await call(app, 'POST', '/v1/orgs', {
      token: owner.token,
      body: { name: 'Agents', slug: uniqueSlug('ag') },
    })
  ).json.id;
});
afterAll(async () => {
  await db.close();
  await sql.end();
});
const base = () => `/v1/orgs/${orgId}`;

describe('agents', () => {
  it('registers an agent and returns the token once', async () => {
    const res = await call(app, 'POST', `${base()}/agents`, {
      token: owner.token,
      body: { name: 'web-1' },
    });
    expect(res.status).toBe(201);
    token = res.json.token;
    agentId = res.json.agent.id;
    expect(token).toMatch(/^cpa_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$/);
    expect(res.json.agent.status).toBe('never_seen');
    const list = await call(app, 'GET', `${base()}/agents`, { token: owner.token });
    expect(JSON.stringify(list.json)).not.toContain(token.split('_')[2]);
    const second = await call(app, 'POST', `${base()}/agents`, {
      token: owner.token,
      body: { name: 'web-2' },
    });
    expect(second.status).toBe(409);
    expect(second.json.code).toBe('LIMIT_AGENTS');
  });

  it('outsiders cannot see agents', async () => {
    expect((await call(app, 'GET', `${base()}/agents`, { token: outsider.token })).status).toBe(
      404,
    );
  });

  it('ingests a batch and ignores a replay', async () => {
    const samples = [sample(4), sample(3), sample(2)];
    const first = await upload(batch(samples));
    expect(first.status).toBe(202);
    expect(first.json).toEqual({ accepted: 3, duplicates: 0, next_upload_after_s: 300 });
    const tooSoon = await upload(batch(samples));
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.headers.get('retry-after')).toBe('60');
    await resetRateLimit();
    const replay = await upload(batch(samples));
    expect(replay.json).toEqual({ accepted: 0, duplicates: 3, next_upload_after_s: 300 });
    const [n] = await sql<
      { n: number }[]
    >`select count(*)::int n from public.agent_metrics where agent_id = ${agentId}`;
    expect(n!.n).toBe(3);
    const agent = await call(app, 'GET', `${base()}/agents/${agentId}`, { token: owner.token });
    expect(agent.json.status).toBe('online');
    expect(agent.json.hostname).toBe('web-1');
    expect(agent.json.last_sample.cpu_pct).toBe(12.5);
    expect(logs.join('\n')).not.toContain(token);
  });

  it('rejects bad tokens, bad bodies and oversized bodies', async () => {
    await resetRateLimit();
    expect((await upload(batch([sample(1)]), 'Agent nope')).status).toBe(401);
    expect((await upload(batch([sample(1)]), `Bearer ${token}`)).status).toBe(401);
    const wrong = `${token.slice(0, -4)}AAAA`;
    expect((await upload(batch([sample(1)]), `Agent ${wrong}`)).status).toBe(401);
    expect((await upload(batch([{ ...sample(1), cpu_pct: 140 }]))).status).toBe(422);
    const many = Array.from({ length: 31 }, (_, i) => sample(40 - i));
    expect((await upload(batch(many))).status).toBe(422);
    const big = { ...batch([sample(1)]), pad: 'x'.repeat(70_000) };
    expect((await upload(big)).status).toBe(422);
  });

  it('serves bucketed metrics for charts', async () => {
    const res = await call(app, 'GET', `${base()}/agents/${agentId}/metrics?range=24h`, {
      token: owner.token,
    });
    expect(res.status).toBe(200);
    expect(res.json.data.length).toBeGreaterThan(0);
    expect(res.json.data[0].cpu_avg).toBeCloseTo(12.5);
    const month = await call(app, 'GET', `${base()}/agents/${agentId}/metrics?range=30d`, {
      token: owner.token,
    });
    expect(month.status).toBe(200);
  });

  it('updates thresholds', async () => {
    const res = await call(app, 'PATCH', `${base()}/agents/${agentId}`, {
      token: owner.token,
      body: { cpu_alert_pct: 80, disk_alert_pct: null },
    });
    expect(res.status).toBe(200);
    expect(res.json.cpu_alert_pct).toBe(80);
    expect(res.json.disk_alert_pct).toBeNull();
  });

  it('a revoked token stops ingest with 403', async () => {
    expect(
      (await call(app, 'POST', `${base()}/agents/${agentId}/revoke`, { token: owner.token }))
        .status,
    ).toBe(204);
    await resetRateLimit();
    const res = await upload(batch([sample(0)]));
    expect(res.status).toBe(403);
    const list = await call(app, 'GET', `${base()}/agents`, { token: owner.token });
    expect(list.json.data[0].status).toBe('revoked');
    expect(
      (await call(app, 'DELETE', `${base()}/agents/${agentId}`, { token: owner.token })).status,
    ).toBe(204);
  });
});
