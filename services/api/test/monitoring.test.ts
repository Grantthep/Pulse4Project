import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import { adminSql, call, createUser, makeApp, uniqueSlug, type TestUser } from './helpers';

/** DNS-over-HTTPS and HTTP verification stand-in: domains listed here "publish" their token. */
const published = new Map<string, string>();
const fakeFetch: typeof fetch = async (input) => {
  const url = new URL(String(input));
  if (url.hostname === 'cloudflare-dns.com') {
    const name = url.searchParams.get('name') ?? '';
    const token = published.get(name.replace(/^_cloudpulse-challenge\./, ''));
    return Response.json({ Status: 0, Answer: token ? [{ type: 16, data: `"${token}"` }] : [] });
  }
  const token = published.get(url.hostname);
  return token ? new Response(token) : new Response('nope', { status: 404 });
};

const { app, db } = makeApp({ fetch: fakeFetch });
let sql: postgres.Sql;
let owner: TestUser;
let viewer: TestUser;
let outsider: TestUser;
let orgId: string;
let domainId: string;

beforeAll(async () => {
  sql = adminSql();
  owner = await createUser(sql, 'mon-owner');
  viewer = await createUser(sql, 'mon-viewer');
  outsider = await createUser(sql, 'mon-outsider');
  const org = await call(app, 'POST', '/v1/orgs', {
    token: owner.token,
    body: { name: 'Mon Org', slug: uniqueSlug('mon') },
  });
  orgId = org.json.id;
  const inv = await call(app, 'POST', `/v1/orgs/${orgId}/invitations`, {
    token: owner.token,
    body: { email: viewer.email, role: 'viewer' },
  });
  await call(app, 'POST', '/v1/invitations/accept', {
    token: viewer.token,
    body: { token: inv.json.token },
  });
});
afterAll(async () => {
  await db.close();
  await sql.end();
});

const base = () => `/v1/orgs/${orgId}`;

describe('domains', () => {
  it('rejects reserved and IP domains', async () => {
    for (const domain of ['localhost.localdomain', 'printer.local', '10.0.0.1']) {
      const res = await call(app, 'POST', `${base()}/domains`, {
        token: owner.token,
        body: { domain, method: 'dns_txt' },
      });
      expect([409, 422]).toContain(res.status);
    }
  });

  it('adds a domain with instructions, fails verification, then verifies', async () => {
    const res = await call(app, 'POST', `${base()}/domains`, {
      token: owner.token,
      body: { domain: 'MySite.com', method: 'dns_txt' },
    });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({
      domain: 'mysite.com',
      status: 'pending',
      instructions: { record_name: '_cloudpulse-challenge.mysite.com' },
    });
    domainId = res.json.id;

    const fail = await call(app, 'POST', `${base()}/domains/${domainId}/verify`, {
      token: owner.token,
    });
    expect(fail.json).toMatchObject({
      status: 'failed',
      last_error: expect.stringMatching(/No TXT record/),
    });

    published.set('mysite.com', res.json.token);
    const ok = await call(app, 'POST', `${base()}/domains/${domainId}/verify`, {
      token: owner.token,
    });
    expect(ok.json.status).toBe('verified');
  });

  it('verifies an exact host over HTTPS', async () => {
    const res = await call(app, 'POST', `${base()}/domains`, {
      token: owner.token,
      body: { domain: 'status.othersite.io', method: 'http_file' },
    });
    expect(res.json.instructions.file_url).toBe(
      'https://status.othersite.io/.well-known/cloudpulse-verification.txt',
    );
    published.set('status.othersite.io', res.json.token);
    const ok = await call(app, 'POST', `${base()}/domains/${res.json.id}/verify`, {
      token: owner.token,
    });
    expect(ok.json.status).toBe('verified');
  });

  it('rejects duplicates and viewers', async () => {
    expect(
      (
        await call(app, 'POST', `${base()}/domains`, {
          token: owner.token,
          body: { domain: 'mysite.com', method: 'dns_txt' },
        })
      ).json.code,
    ).toBe('DOMAIN_TAKEN');
    expect(
      (
        await call(app, 'POST', `${base()}/domains`, {
          token: viewer.token,
          body: { domain: 'x.com', method: 'dns_txt' },
        })
      ).status,
    ).toBe(403);
    expect(
      (await call(app, 'GET', `${base()}/domains`, { token: viewer.token })).json.data.length,
    ).toBe(2);
    expect((await call(app, 'GET', `${base()}/domains`, { token: outsider.token })).status).toBe(
      404,
    );
  });
});

describe('monitors', () => {
  let monitorId: string;

  it('blocks SSRF targets with URL_POLICY before touching the database', async () => {
    for (const url of [
      'http://169.254.169.254/',
      'http://localhost:8080/',
      'https://user:pw@mysite.com/',
      'https://mysite.com:22/',
    ]) {
      const res = await call(app, 'POST', `${base()}/monitors`, {
        token: owner.token,
        body: { type: 'http', name: 'bad', url },
      });
      expect(res.status).toBe(422);
      expect(res.json.code).toBe('URL_POLICY');
    }
  });

  it('requires a verified domain', async () => {
    const res = await call(app, 'POST', `${base()}/monitors`, {
      token: owner.token,
      body: { type: 'http', name: 'other', url: 'https://unverified.net/' },
    });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('DOMAIN_NOT_VERIFIED');
  });

  it('creates, reads, updates, pauses and resumes a monitor', async () => {
    const res = await call(app, 'POST', `${base()}/monitors`, {
      token: owner.token,
      body: {
        type: 'keyword',
        name: 'Homepage',
        url: 'https://www.MySite.com/#top',
        keyword: 'Welcome',
      },
    });
    expect(res.status).toBe(201);
    expect(res.json.monitor).toMatchObject({
      url: 'https://www.mysite.com/',
      host: 'www.mysite.com',
      state: 'pending',
      interval_s: 300,
    });
    expect(res.json.heartbeat_token).toBeNull();
    monitorId = res.json.monitor.id;

    const one = await call(app, 'GET', `${base()}/monitors/${monitorId}`, { token: viewer.token });
    expect(one.json.stats).toMatchObject({ checks_24h: 0, uptime_24h: null });

    const upd = await call(app, 'PATCH', `${base()}/monitors/${monitorId}`, {
      token: owner.token,
      body: { name: 'Home', interval_s: 600 },
    });
    expect(upd.json).toMatchObject({ name: 'Home', interval_s: 600 });
    const badMove = await call(app, 'PATCH', `${base()}/monitors/${monitorId}`, {
      token: owner.token,
      body: { url: 'https://evil.com/' },
    });
    expect(badMove.json.code).toBe('DOMAIN_NOT_VERIFIED');

    expect(
      (await call(app, 'POST', `${base()}/monitors/${monitorId}/pause`, { token: owner.token }))
        .json.state,
    ).toBe('paused');
    expect(
      (await call(app, 'POST', `${base()}/monitors/${monitorId}/resume`, { token: owner.token }))
        .json.state,
    ).toBe('pending');
  });

  it('lets viewers read but not write, and hides other orgs', async () => {
    expect(
      (await call(app, 'GET', `${base()}/monitors`, { token: viewer.token })).json.data.length,
    ).toBe(1);
    expect(
      (await call(app, 'POST', `${base()}/monitors/${monitorId}/pause`, { token: viewer.token }))
        .status,
    ).toBe(403);
    expect(
      (await call(app, 'GET', `${base()}/monitors/${monitorId}`, { token: outsider.token })).status,
    ).toBe(404);
  });

  it('serves results, series and the dashboard', async () => {
    await sql`
      insert into public.check_results (monitor_id, scheduled_for, checked_at, ok, status_code, response_ms, error_category)
      select ${monitorId}, now() - make_interval(mins => i * 5), now() - make_interval(mins => i * 5), i % 10 <> 0,
             case when i % 10 = 0 then 503 else 200 end, 100 + i, case when i % 10 = 0 then 5 else 0 end
      from generate_series(1, 40) i`;
    const page = await call(app, 'GET', `${base()}/monitors/${monitorId}/results?limit=15`, {
      token: viewer.token,
    });
    expect(page.json.data).toHaveLength(15);
    expect(page.json.next_before).toBeTruthy();
    const next = await call(
      app,
      'GET',
      `${base()}/monitors/${monitorId}/results?limit=50&before=${encodeURIComponent(page.json.next_before)}`,
      { token: viewer.token },
    );
    expect(next.json.data).toHaveLength(25);
    expect(next.json.next_before).toBeNull();
    const fails = await call(
      app,
      'GET',
      `${base()}/monitors/${monitorId}/results?failures_only=true`,
      { token: viewer.token },
    );
    expect(fails.json.data).toHaveLength(4);

    const series = await call(app, 'GET', `${base()}/monitors/${monitorId}/series?range=24h`, {
      token: viewer.token,
    });
    expect(series.json.data.reduce((a: number, p: { checks: number }) => a + p.checks, 0)).toBe(40);

    const one = await call(app, 'GET', `${base()}/monitors/${monitorId}`, { token: viewer.token });
    expect(one.json.stats).toMatchObject({ checks_24h: 40, uptime_24h: 90 });

    const dash = await call(app, 'GET', `${base()}/dashboard`, { token: viewer.token });
    expect(dash.json).toMatchObject({ total: 1, uptime_24h: 90, limits: { monitors: 5, used: 1 } });
    expect(dash.json.recent_failures[0]).toMatchObject({ monitor_name: 'Home', status_code: 503 });
  });

  it('heartbeat: create, ping without auth, rotate', async () => {
    const res = await call(app, 'POST', `${base()}/monitors`, {
      token: owner.token,
      body: { type: 'heartbeat', name: 'Nightly backup' },
    });
    const token: string = res.json.heartbeat_token;
    expect(token).toMatch(/^cph_/);
    const id = res.json.monitor.id;

    expect((await call(app, 'POST', `/heartbeat/${token}`)).json).toBe('ok\n');
    expect((await call(app, 'GET', `/heartbeat/${token}`)).json).toBe('ok (already received)\n');
    expect((await call(app, 'GET', '/heartbeat/cph_' + 'x'.repeat(43))).status).toBe(404);
    expect((await call(app, 'GET', '/heartbeat/garbage')).status).toBe(404);

    const rotated = await call(app, 'POST', `${base()}/monitors/${id}/rotate-token`, {
      token: owner.token,
    });
    expect((await call(app, 'GET', `/heartbeat/${token}`)).status).toBe(404);
    expect(rotated.json.heartbeat_token).not.toBe(token);
    const m = await call(app, 'GET', `${base()}/monitors/${id}`, { token: owner.token });
    expect(m.json.monitor.last_heartbeat_at).toBeTruthy();
  });

  it('deleting a domain in use is refused; deleting a monitor needs admin', async () => {
    expect(
      (await call(app, 'DELETE', `${base()}/domains/${domainId}`, { token: owner.token })).status,
    ).toBe(409);
    expect(
      (await call(app, 'DELETE', `${base()}/monitors/${monitorId}`, { token: viewer.token }))
        .status,
    ).toBe(403);
    expect(
      (await call(app, 'DELETE', `${base()}/monitors/${monitorId}`, { token: owner.token })).status,
    ).toBe(204);
    expect(
      (await call(app, 'DELETE', `${base()}/domains/${domainId}`, { token: owner.token })).status,
    ).toBe(204);
  });
});
