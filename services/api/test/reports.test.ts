import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import { adminSql, call, createUser, makeApp, uniqueSlug, type TestUser } from './helpers';

const { app, db } = makeApp();
let sql: postgres.Sql;
let owner: TestUser;
let stranger: TestUser;
let orgId: string;
let monitorId: string;
const month = new Date().toISOString().slice(0, 7);

beforeAll(async () => {
  sql = adminSql();
  owner = await createUser(sql, 'rep-owner');
  stranger = await createUser(sql, 'rep-stranger');
  orgId = (
    await call(app, 'POST', '/v1/orgs', {
      token: owner.token,
      body: { name: 'Reports', slug: uniqueSlug('rep') },
    })
  ).json.id;
  await sql`
    insert into public.verified_domains (org_id, domain, method, token, status, verified_at)
    values (${orgId}, 'reporthost.net', 'dns_txt', 'cp-verify=00000000000000000000000000000002', 'verified', now())`;
  monitorId = (
    await call(app, 'POST', `/v1/orgs/${orgId}/monitors`, {
      token: owner.token,
      body: { type: 'http', name: '=cmd|calc', url: 'https://www.reporthost.net/' },
    })
  ).json.monitor.id;
  await sql`
    insert into public.check_results (monitor_id, scheduled_for, checked_at, ok, status_code, response_ms)
    select ${monitorId}, now() - make_interval(mins => g), now() - make_interval(mins => g), g <> 2, 200, 100 * g
    from generate_series(1, 4) g`;
});
afterAll(async () => {
  await db.close();
  await sql.end();
});

describe('monthly report', () => {
  it('returns JSON with real counts', async () => {
    const res = await call(app, 'GET', `/v1/orgs/${orgId}/reports/monthly?month=${month}`, {
      token: owner.token,
    });
    expect(res.status).toBe(200);
    expect(res.json.month).toBe(month);
    expect(res.json.complete).toBe(false);
    expect(res.json.monitors).toHaveLength(1);
    expect(res.json.monitors[0]).toMatchObject({ checks: 4, failures: 1, uptime_pct: 75 });
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('exports CSV with formula injection neutralised', async () => {
    const res = await call(
      app,
      'GET',
      `/v1/orgs/${orgId}/reports/monthly?month=${month}&format=csv`,
      {
        token: owner.token,
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toContain(`cloudpulse-uptime-${month}.csv`);
    const lines = (res.json as string).trim().split('\r\n');
    expect(lines[0]).toBe(
      'monitor,type,checks,failures,uptime_pct,avg_ms,max_ms,incidents,downtime_minutes',
    );
    expect(lines[1]!.startsWith("'=cmd|calc,http,4,1,75,")).toBe(true);
  });

  it('rejects a bad month and a future month', async () => {
    const bad = await call(app, 'GET', `/v1/orgs/${orgId}/reports/monthly?month=2026-13`, {
      token: owner.token,
    });
    expect(bad.status).toBe(422);
    const future = await call(app, 'GET', `/v1/orgs/${orgId}/reports/monthly?month=2999-01`, {
      token: owner.token,
    });
    expect(future.status).toBe(422);
  });

  it('is not readable by another account', async () => {
    const res = await call(app, 'GET', `/v1/orgs/${orgId}/reports/monthly?month=${month}`, {
      token: stranger.token,
    });
    expect(res.status).toBe(404);
  });
});
