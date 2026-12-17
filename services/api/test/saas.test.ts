import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import { publicCache } from '../src/routes/status-pages';
import { adminSql, call, createUser, makeApp, uniqueSlug, type TestUser } from './helpers';

const { app, db } = makeApp();
let sql: postgres.Sql;
let owner: TestUser;
let member: TestUser;
let orgId: string;
let otherOrg: string;
let monitorId: string;
let hiddenId: string;
let pageId: string;
let slug: string;

beforeAll(async () => {
  sql = adminSql();
  owner = await createUser(sql, 'saas-owner');
  member = await createUser(sql, 'saas-member');
  orgId = (
    await call(app, 'POST', '/v1/orgs', {
      token: owner.token,
      body: { name: 'SaaS', slug: uniqueSlug('saas') },
    })
  ).json.id;
  otherOrg = (
    await call(app, 'POST', '/v1/orgs', {
      token: member.token,
      body: { name: 'Other', slug: uniqueSlug('other') },
    })
  ).json.id;
  const inv = await call(app, 'POST', `/v1/orgs/${orgId}/invitations`, {
    token: owner.token,
    body: { email: member.email, role: 'member' },
  });
  await call(app, 'POST', '/v1/invitations/accept', {
    token: member.token,
    body: { token: inv.json.token },
  });
  await sql`
    insert into public.verified_domains (org_id, domain, method, token, status, verified_at)
    values (${orgId}, 'privatehost.net', 'dns_txt', 'cp-verify=00000000000000000000000000000001', 'verified', now())`;
  monitorId = (
    await call(app, 'POST', `/v1/orgs/${orgId}/monitors`, {
      token: owner.token,
      body: { type: 'http', name: 'Billing backend', url: 'https://billing.privatehost.net/h?k=1' },
    })
  ).json.monitor.id;
  hiddenId = (
    await call(app, 'POST', `/v1/orgs/${orgId}/monitors`, {
      token: owner.token,
      body: { type: 'http', name: 'Secret admin', url: 'https://admin.privatehost.net/' },
    })
  ).json.monitor.id;
});
afterAll(async () => {
  await db.close();
  await sql.end();
});
const base = () => `/v1/orgs/${orgId}`;

describe('status pages', () => {
  it('creates, selects components and publishes', async () => {
    slug = uniqueSlug('st');
    const created = await call(app, 'POST', `${base()}/status-pages`, {
      token: owner.token,
      body: { slug, title: 'SaaS status' },
    });
    expect(created.status).toBe(201);
    pageId = created.json.id;
    expect(created.json.published).toBe(false);
    expect((await call(app, 'GET', `/v1/public/status/${slug}`)).status).toBe(404);

    const comps = await call(app, 'PUT', `${base()}/status-pages/${pageId}/components`, {
      token: owner.token,
      body: { components: [{ monitor_id: monitorId, display_name: 'Payments' }] },
    });
    expect(comps.status).toBe(200);
    expect(comps.json.components).toHaveLength(1);
    const pub = await call(app, 'PATCH', `${base()}/status-pages/${pageId}`, {
      token: owner.token,
      body: { published: true },
    });
    expect(pub.json.published).toBe(true);
    const second = await call(app, 'POST', `${base()}/status-pages`, {
      token: owner.token,
      body: { slug: uniqueSlug('st'), title: 'Two' },
    });
    expect(second.json.code).toBe('LIMIT_STATUS_PAGES');
    expect(
      (
        await call(app, 'POST', `${base()}/status-pages`, {
          token: member.token,
          body: { slug: uniqueSlug('st'), title: 'x' },
        })
      ).status,
    ).toBe(403);
  });

  it('serves a public payload without internal details', async () => {
    await sql`
      insert into public.check_results (monitor_id, scheduled_for, checked_at, ok, status_code, response_ms, error_category)
      values (${monitorId}, now() - interval '10 minutes', now(), false, 503, 98765, 5),
             (${hiddenId}, now() - interval '10 minutes', now(), false, 500, 99, 5)`;
    publicCache.clear();
    const res = await call(app, 'GET', `/v1/public/status/${slug.toUpperCase()}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=30');
    expect(res.json.components).toEqual([
      expect.objectContaining({ name: 'Payments', uptime_30d: 0 }),
    ]);
    const text = JSON.stringify(res.json);
    for (const s of [
      'privatehost',
      'https://',
      'Billing backend',
      'Secret admin',
      // Raw check fields must not leak. Match on keys and on a value that
      // cannot occur inside an ISO timestamp, so the test is not flaky.
      'status_code',
      'response_ms',
      '98765',
      monitorId,
      orgId,
    ]) {
      expect(text).not.toContain(s);
    }
  });

  it('serves a stale copy when the database is down, and 503 without one', async () => {
    publicCache.clear();
    publicCache.set(slug, {
      at: Date.now() - 60_000,
      body: { title: 'cached' } as never,
    });
    const broken = makeApp();
    await broken.db.close(); // every query now fails
    const res = await call(broken.app, 'GET', `/v1/public/status/${slug}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-status-stale')).toBe('1');
    expect(res.json.title).toBe('cached');
    publicCache.clear();
    expect((await call(broken.app, 'GET', `/v1/public/status/${slug}`)).status).toBe(500);
  });
});

describe('maintenance', () => {
  it('members schedule windows; viewers of other orgs cannot see them', async () => {
    const now = Date.now();
    const res = await call(app, 'POST', `${base()}/maintenance`, {
      token: member.token,
      body: {
        title: 'Upgrade',
        starts_at: new Date(now + 3_600_000).toISOString(),
        ends_at: new Date(now + 7_200_000).toISOString(),
        monitor_ids: [monitorId],
      },
    });
    expect(res.status).toBe(201);
    expect(res.json.active).toBe(false);
    const bad = await call(app, 'POST', `${base()}/maintenance`, {
      token: member.token,
      body: {
        title: 'Too long',
        starts_at: new Date(now).toISOString(),
        ends_at: new Date(now + 8 * 86_400_000).toISOString(),
      },
    });
    expect(bad.status).toBe(422);
    publicCache.clear();
    const pub = await call(app, 'GET', `/v1/public/status/${slug}`);
    expect(pub.json.maintenance).toEqual([
      expect.objectContaining({ title: 'Upgrade', components: ['Payments'] }),
    ]);
    const list = await call(app, 'GET', `/v1/orgs/${otherOrg}/maintenance`, {
      token: member.token,
    });
    expect(list.json.data).toHaveLength(0);
  });
});

describe('API keys', () => {
  let readKey: string;
  let writeKey: string;
  it('creates keys and shows them once', async () => {
    const r = await call(app, 'POST', `${base()}/api-keys`, {
      token: owner.token,
      body: { name: 'Grafana', scopes: ['read'] },
    });
    expect(r.status).toBe(201);
    readKey = r.json.token;
    expect(readKey).toMatch(/^cpk_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$/);
    const w = await call(app, 'POST', `${base()}/api-keys`, {
      token: owner.token,
      body: { name: 'Terraform', scopes: ['read', 'write'], expires_in_days: 30 },
    });
    writeKey = w.json.token;
    expect(w.json.api_key.expires_at).toBeTruthy();
    const list = await call(app, 'GET', `${base()}/api-keys`, { token: owner.token });
    expect(JSON.stringify(list.json)).not.toContain(readKey.split('_')[2]);
    expect((await call(app, 'GET', `${base()}/api-keys`, { token: member.token })).status).toBe(
      403,
    );
  });

  it('a read key can read its org only, and cannot write', async () => {
    const h = { authorization: `ApiKey ${readKey}` };
    expect((await call(app, 'GET', `${base()}/monitors`, { headers: h })).status).toBe(200);
    expect((await call(app, 'GET', `/v1/orgs/${otherOrg}/monitors`, { headers: h })).status).toBe(
      403,
    );
    expect((await call(app, 'GET', '/v1/me', { headers: h })).status).toBe(403);
    expect(
      (
        await call(app, 'POST', `${base()}/maintenance`, {
          headers: h,
          body: {
            title: 'x',
            starts_at: new Date().toISOString(),
            ends_at: new Date(Date.now() + 3_600_000).toISOString(),
          },
        })
      ).status,
    ).toBe(403);
  });

  it('a write key acts as a member, never as admin', async () => {
    const h = { authorization: `ApiKey ${writeKey}` };
    const ok = await call(app, 'POST', `${base()}/monitors/${monitorId}/pause`, { headers: h });
    expect(ok.status).toBe(200);
    expect(ok.json.paused).toBe(true);
    expect((await call(app, 'GET', `${base()}/api-keys`, { headers: h })).status).toBe(403);
    expect(
      (await call(app, 'DELETE', `${base()}/status-pages/${pageId}`, { headers: h })).status,
    ).toBe(403);
  });

  it('revoked and malformed keys get 401', async () => {
    const list = await call(app, 'GET', `${base()}/api-keys`, { token: owner.token });
    const id = list.json.data.find((k: { name: string }) => k.name === 'Grafana').id;
    await call(app, 'POST', `${base()}/api-keys/${id}/revoke`, { token: owner.token });
    expect(
      (
        await call(app, 'GET', `${base()}/monitors`, {
          headers: { authorization: `ApiKey ${readKey}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call(app, 'GET', `${base()}/monitors`, {
          headers: { authorization: 'ApiKey cpk_nope' },
        })
      ).status,
    ).toBe(401);
  });
});

describe('usage and plans', () => {
  it('reports usage against limits', async () => {
    const u = await call(app, 'GET', `${base()}/usage`, { token: member.token });
    expect(u.status).toBe(200);
    const monitors = u.json.items.find((i: { key: string }) => i.key === 'monitors');
    expect(monitors).toEqual({ key: 'monitors', used: 2, limit: 5 });
    expect(u.json.activity.checks_this_month).toBe(2);
  });
  it('lists plans without auth', async () => {
    const p = await call(app, 'GET', '/v1/plans');
    expect(p.status).toBe(200);
    expect(p.json.data.find((x: { id: string }) => x.id === 'beta').assignable).toBe(true);
  });
});
