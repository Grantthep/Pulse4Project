import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import {
  adminSql,
  call,
  createUser,
  makeApp,
  tokenFor,
  uniqueSlug,
  type TestUser,
} from './helpers';

const { app, db, logs } = makeApp();
let sql: postgres.Sql;

beforeAll(() => {
  sql = adminSql();
});
afterAll(async () => {
  await db.close();
  await sql.end();
});

describe('system', () => {
  it('reports liveness and readiness', async () => {
    expect((await call(app, 'GET', '/healthz')).json).toEqual({ status: 'ok' });
    expect((await call(app, 'GET', '/readyz')).json).toEqual({ status: 'ready' });
  });

  it('serves an OpenAPI document listing the routes', async () => {
    const res = await call(app, 'GET', '/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.json.openapi).toBe('3.1.0');
    expect(Object.keys(res.json.paths)).toEqual(
      expect.arrayContaining([
        '/v1/me',
        '/v1/orgs',
        '/v1/orgs/{orgId}/members',
        '/v1/invitations/accept',
      ]),
    );
  });

  it('returns problem+json with a request id for unknown routes', async () => {
    const res = await call(app, 'GET', '/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect(res.json.request_id).toBe(res.headers.get('x-request-id'));
  });
});

describe('authentication', () => {
  let user: TestUser;
  beforeAll(async () => {
    user = await createUser(sql, 'auth');
  });

  it('rejects missing, malformed, expired, wrongly signed and wrong-issuer tokens', async () => {
    expect((await call(app, 'GET', '/v1/me')).status).toBe(401);
    expect(
      (await call(app, 'GET', '/v1/me', { headers: { authorization: 'Basic abc' } })).status,
    ).toBe(401);
    const expired = await tokenFor(user.id, user.email, { expiresIn: '-1m' });
    expect((await call(app, 'GET', '/v1/me', { token: expired })).status).toBe(401);
    const forged = await tokenFor(user.id, user.email, {
      secret: 'another-secret-another-secret-another-secret',
    });
    expect((await call(app, 'GET', '/v1/me', { token: forged })).status).toBe(401);
    const wrongIssuer = await tokenFor(user.id, user.email, {
      issuer: 'https://evil.example/auth/v1',
    });
    expect((await call(app, 'GET', '/v1/me', { token: wrongIssuer })).status).toBe(401);
    const anonRole = await tokenFor(user.id, user.email, { role: 'anon' });
    expect((await call(app, 'GET', '/v1/me', { token: anonRole })).status).toBe(401);
  });

  it('returns the profile and lets the user update it', async () => {
    const me = await call(app, 'GET', '/v1/me', { token: user.token });
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({
      id: user.id,
      email: user.email,
      time_zone: 'UTC',
      organizations: [],
    });
    const upd = await call(app, 'PATCH', '/v1/me', {
      token: user.token,
      body: { display_name: 'Pat', time_zone: 'Asia/Bangkok' },
    });
    expect(upd.status).toBe(200);
    expect(upd.json).toMatchObject({ display_name: 'Pat', time_zone: 'Asia/Bangkok' });
    const bad = await call(app, 'PATCH', '/v1/me', {
      token: user.token,
      body: { time_zone: 'Nowhere/Land' },
    });
    expect(bad.status).toBe(422);
    expect(bad.json.code).toBe('VALIDATION');
  });

  it('never writes tokens to logs', async () => {
    await call(app, 'GET', '/v1/me', { token: user.token });
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) expect(line).not.toContain(user.token.slice(0, 20));
  });
});

describe('organizations and tenant isolation', () => {
  let alice: TestUser;
  let bob: TestUser;
  let orgA: string;
  let orgB: string;

  beforeAll(async () => {
    alice = await createUser(sql, 'alice');
    bob = await createUser(sql, 'bob');
    const a = await call(app, 'POST', '/v1/orgs', {
      token: alice.token,
      body: { name: 'Alice Co', slug: uniqueSlug('alice') },
    });
    const b = await call(app, 'POST', '/v1/orgs', {
      token: bob.token,
      body: { name: 'Bob Co', slug: uniqueSlug('bob') },
    });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    orgA = a.json.id;
    orgB = b.json.id;
  });

  it('creates an org with the creator as owner on the beta plan', async () => {
    const res = await call(app, 'GET', `/v1/orgs/${orgA}`, { token: alice.token });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      id: orgA,
      role: 'owner',
      member_count: 1,
      plan: { id: 'beta' },
    });
  });

  it('rejects a duplicate slug and invalid input', async () => {
    const slug = uniqueSlug('dup');
    expect(
      (await call(app, 'POST', '/v1/orgs', { token: alice.token, body: { name: 'One', slug } }))
        .status,
    ).toBe(201);
    const dup = await call(app, 'POST', '/v1/orgs', {
      token: bob.token,
      body: { name: 'Two', slug },
    });
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe('SLUG_TAKEN');
    const bad = await call(app, 'POST', '/v1/orgs', {
      token: bob.token,
      body: { name: 'x', slug: 'Not Valid!' },
    });
    expect(bad.status).toBe(422);
    expect(bad.json.errors.map((e: { path: string }) => e.path)).toEqual(
      expect.arrayContaining(['name', 'slug']),
    );
  });

  it('hides other organizations entirely (404, not 403)', async () => {
    for (const [method, path, body] of [
      ['GET', `/v1/orgs/${orgB}`, undefined],
      ['PATCH', `/v1/orgs/${orgB}`, { name: 'Hacked' }],
      ['GET', `/v1/orgs/${orgB}/members`, undefined],
      ['POST', `/v1/orgs/${orgB}/invitations`, { email: 'x@example.com', role: 'admin' }],
      ['GET', `/v1/orgs/${orgB}/audit-logs`, undefined],
      ['DELETE', `/v1/orgs/${orgB}/members/${bob.id}`, undefined],
    ] as const) {
      const res = await call(app, method, path, { token: alice.token, body });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect((await call(app, 'GET', '/v1/orgs/not-a-uuid', { token: alice.token })).status).toBe(
      404,
    );
    const stillBob = await call(app, 'GET', `/v1/orgs/${orgB}`, { token: bob.token });
    expect(stillBob.json.name).toBe('Bob Co');
  });

  it('lists only the caller’s organizations in /me', async () => {
    const me = await call(app, 'GET', '/v1/me', { token: alice.token });
    const ids = me.json.organizations.map((o: { id: string }) => o.id);
    expect(ids).toContain(orgA);
    expect(ids).not.toContain(orgB);
  });
});

describe('roles, invitations and audit', () => {
  let owner: TestUser;
  let admin: TestUser;
  let viewer: TestUser;
  let outsider: TestUser;
  let org: string;
  let slug: string;

  async function invite(email: string, role: string, as = owner) {
    return call(app, 'POST', `/v1/orgs/${org}/invitations`, {
      token: as.token,
      body: { email, role },
    });
  }

  beforeAll(async () => {
    owner = await createUser(sql, 'owner');
    admin = await createUser(sql, 'admin');
    viewer = await createUser(sql, 'viewer');
    outsider = await createUser(sql, 'outsider');
    slug = uniqueSlug('acme');
    org = (
      await call(app, 'POST', '/v1/orgs', { token: owner.token, body: { name: 'Acme', slug } })
    ).json.id;
  });

  it('runs the invitation flow end to end', async () => {
    const inv = await invite(admin.email, 'admin');
    expect(inv.status).toBe(201);
    expect(inv.json.token).toMatch(/^cpi_[A-Za-z0-9_-]{43}$/);
    expect(inv.json.accept_url).toBe(`http://localhost:5173/invite#${inv.json.token}`);

    const list = await call(app, 'GET', `/v1/orgs/${org}/invitations`, { token: owner.token });
    expect(list.json.data.map((i: { email: string }) => i.email)).toContain(admin.email);
    expect(JSON.stringify(list.json)).not.toContain(inv.json.token);

    const wrong = await call(app, 'POST', '/v1/invitations/accept', {
      token: outsider.token,
      body: { token: inv.json.token },
    });
    expect(wrong.status).toBe(400);
    expect(wrong.json.code).toBe('INVITE_INVALID');

    const ok = await call(app, 'POST', '/v1/invitations/accept', {
      token: admin.token,
      body: { token: inv.json.token },
    });
    expect(ok.status).toBe(200);
    expect(ok.json.org_id).toBe(org);

    const v = await invite(viewer.email, 'viewer');
    expect(
      (
        await call(app, 'POST', '/v1/invitations/accept', {
          token: viewer.token,
          body: { token: v.json.token },
        })
      ).status,
    ).toBe(200);

    const members = await call(app, 'GET', `/v1/orgs/${org}/members`, { token: viewer.token });
    expect(members.json.data.map((m: { role: string }) => m.role).sort()).toEqual([
      'admin',
      'owner',
      'viewer',
    ]);
  });

  it('enforces the role matrix', async () => {
    expect((await invite('someone@example.com', 'viewer', viewer)).status).toBe(403);
    expect(
      (await call(app, 'PATCH', `/v1/orgs/${org}`, { token: viewer.token, body: { name: 'Nope' } }))
        .status,
    ).toBe(403);
    expect(
      (await call(app, 'GET', `/v1/orgs/${org}/audit-logs`, { token: viewer.token })).status,
    ).toBe(403);
    expect(
      (await call(app, 'GET', `/v1/orgs/${org}/invitations`, { token: viewer.token })).status,
    ).toBe(403);

    const promote = await call(app, 'PATCH', `/v1/orgs/${org}/members/${admin.id}`, {
      token: admin.token,
      body: { role: 'owner' },
    });
    expect(promote.status).toBe(403);
    const removeOwner = await call(app, 'DELETE', `/v1/orgs/${org}/members/${owner.id}`, {
      token: admin.token,
    });
    expect(removeOwner.status).toBe(403);
    const del = await call(app, 'DELETE', `/v1/orgs/${org}`, {
      token: admin.token,
      body: { confirm: slug },
    });
    expect(del.status).toBe(403);

    expect(
      (
        await call(app, 'PATCH', `/v1/orgs/${org}`, {
          token: admin.token,
          body: { name: 'Acme Inc' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(app, 'PATCH', `/v1/orgs/${org}/members/${viewer.id}`, {
          token: admin.token,
          body: { role: 'member' },
        })
      ).status,
    ).toBe(204);
  });

  it('protects the last owner', async () => {
    const demote = await call(app, 'PATCH', `/v1/orgs/${org}/members/${owner.id}`, {
      token: owner.token,
      body: { role: 'admin' },
    });
    expect(demote.status).toBe(409);
    expect(demote.json.code).toBe('LAST_OWNER');
    const leave = await call(app, 'DELETE', `/v1/orgs/${org}/members/${owner.id}`, {
      token: owner.token,
    });
    expect(leave.json.code).toBe('LAST_OWNER');
  });

  it('records audit entries with cursor pagination', async () => {
    const first = await call(app, 'GET', `/v1/orgs/${org}/audit-logs?limit=2`, {
      token: admin.token,
    });
    expect(first.status).toBe(200);
    expect(first.json.data).toHaveLength(2);
    expect(first.json.next_cursor).toBeTruthy();
    const second = await call(
      app,
      'GET',
      `/v1/orgs/${org}/audit-logs?limit=100&cursor=${first.json.next_cursor}`,
      { token: admin.token },
    );
    const actions = [...first.json.data, ...second.json.data].map(
      (e: { action: string }) => e.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining([
        'org.created',
        'invitation.created',
        'invitation.accepted',
        'org.updated',
        'member.role_changed',
      ]),
    );
    const ids = [...first.json.data, ...second.json.data].map((e: { id: string }) => Number(e.id));
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    const filtered = await call(app, 'GET', `/v1/orgs/${org}/audit-logs?action=org.updated`, {
      token: admin.token,
    });
    expect(filtered.json.data.every((e: { action: string }) => e.action === 'org.updated')).toBe(
      true,
    );
    expect(
      (await call(app, 'GET', `/v1/orgs/${org}/audit-logs?cursor=!!`, { token: admin.token }))
        .status,
    ).toBe(422);
  });

  it('lets a member leave and the owner delete the org with confirmation', async () => {
    expect(
      (await call(app, 'DELETE', `/v1/orgs/${org}/members/${viewer.id}`, { token: viewer.token }))
        .status,
    ).toBe(204);
    const wrong = await call(app, 'DELETE', `/v1/orgs/${org}`, {
      token: owner.token,
      body: { confirm: 'nope' },
    });
    expect(wrong.status).toBe(422);
    expect(
      (
        await call(app, 'DELETE', `/v1/orgs/${org}`, {
          token: owner.token,
          body: { confirm: slug },
        })
      ).status,
    ).toBe(204);
    expect((await call(app, 'GET', `/v1/orgs/${org}`, { token: owner.token })).status).toBe(404);
  });
});

describe('rate limiting and CORS', () => {
  it('limits sensitive endpoints and sets Retry-After', async () => {
    const limited = makeApp({ limits: { sensitive: 2 } });
    const u = await createUser(sql, 'rl');
    const body = { token: 'cpi_' + 'A'.repeat(43) };
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push(
        (await call(limited.app, 'POST', '/v1/invitations/accept', { token: u.token, body }))
          .status,
      );
    }
    expect(statuses).toEqual([400, 400, 429]);
    const res = await call(limited.app, 'POST', '/v1/invitations/accept', { token: u.token, body });
    expect(res.headers.get('retry-after')).toBe('60');
    await limited.db.close();
  });

  it('only allows the configured origin', async () => {
    const ok = await call(app, 'OPTIONS', '/v1/me', {
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'GET' },
    });
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const evil = await call(app, 'OPTIONS', '/v1/me', {
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' },
    });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
  });
});
