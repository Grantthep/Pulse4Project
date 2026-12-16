import { decryptSecret, importSecretKey } from '@cloudpulse/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import { adminSql, call, createUser, env, makeApp, uniqueSlug, type TestUser } from './helpers';

const { app, db, logs } = makeApp();
let sql: postgres.Sql;
let owner: TestUser;
let member: TestUser;
let outsider: TestUser;
let orgId: string;
let monitorId: string;
const HOOK =
  'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJ_-0123456789';

beforeAll(async () => {
  sql = adminSql();
  owner = await createUser(sql, 'rel-owner');
  member = await createUser(sql, 'rel-member');
  outsider = await createUser(sql, 'rel-outsider');
  orgId = (
    await call(app, 'POST', '/v1/orgs', {
      token: owner.token,
      body: { name: 'Rel', slug: uniqueSlug('rel') },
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
  const [d] = await sql<{ id: string }[]>`
    insert into public.verified_domains (org_id, domain, method, token, status, verified_at)
    values (${orgId}, 'relsite.com', 'dns_txt', 'cp-verify=00000000000000000000000000000000', 'verified', now()) returning id`;
  void d;
  monitorId = (
    await call(app, 'POST', `/v1/orgs/${orgId}/monitors`, {
      token: owner.token,
      body: { type: 'http', name: 'Rel API', url: 'https://api.relsite.com/' },
    })
  ).json.monitor.id;
});
afterAll(async () => {
  await db.close();
  await sql.end();
});
const base = () => `/v1/orgs/${orgId}`;

describe('notification channels', () => {
  let discordId: string;
  it('encrypts Discord webhooks and never returns them', async () => {
    const bad = await call(app, 'POST', `${base()}/channels`, {
      token: owner.token,
      body: { type: 'discord', name: 'x', webhook_url: 'https://evil.com/api/webhooks/1/2' },
    });
    expect(bad.status).toBe(422);
    const res = await call(app, 'POST', `${base()}/channels`, {
      token: owner.token,
      body: { type: 'discord', name: 'Ops', webhook_url: HOOK },
    });
    expect(res.status).toBe(201);
    discordId = res.json.channel.id;
    expect(res.json.channel.secret_hint).toBe('…6789');
    expect(JSON.stringify(res.json)).not.toContain('webhooks');
    const [row] = await sql<
      { secret_ciphertext: string }[]
    >`select secret_ciphertext from public.notification_channels where id = ${discordId}`;
    expect(row!.secret_ciphertext).not.toContain('discord');
    const key = await importSecretKey(env.CHANNEL_SECRET_KEY!);
    expect(await decryptSecret(key, row!.secret_ciphertext, orgId)).toBe(HOOK);
    expect(logs.join('\n')).not.toContain('webhooks/123456789012345678');
  });

  it('members cannot manage or see channels; outsiders get 404', async () => {
    expect((await call(app, 'GET', `${base()}/channels`, { token: member.token })).status).toBe(
      403,
    );
    expect((await call(app, 'GET', `${base()}/channels`, { token: outsider.token })).status).toBe(
      404,
    );
  });

  it('links a Telegram chat through the bot webhook', async () => {
    const res = await call(app, 'POST', `${base()}/channels`, {
      token: owner.token,
      body: { type: 'telegram', name: 'Phone' },
    });
    const { code, deep_link, command } = res.json.telegram_link;
    expect(deep_link).toBe(`https://t.me/CloudPulseTestBot?start=${code}`);
    expect(command).toBe(`/start ${code}`);
    const update = {
      message: { text: `/start ${code}`, chat: { id: 987654, first_name: 'Grant' } },
    };
    expect((await call(app, 'POST', '/telegram/webhook', { body: update })).status).toBe(401);
    expect(
      (
        await call(app, 'POST', '/telegram/webhook', {
          body: update,
          headers: { 'x-telegram-bot-api-secret-token': 'wrong' },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call(app, 'POST', '/telegram/webhook', {
          body: update,
          headers: { 'x-telegram-bot-api-secret-token': env.TELEGRAM_WEBHOOK_SECRET! },
        })
      ).status,
    ).toBe(200);
    const list = await call(app, 'GET', `${base()}/channels`, { token: owner.token });
    expect(list.json.data.find((c: { name: string }) => c.name === 'Phone')).toMatchObject({
      telegram_linked: true,
      telegram_chat_title: 'Grant',
    });
  });

  it('queues a test message, once a minute', async () => {
    expect(
      (await call(app, 'POST', `${base()}/channels/${discordId}/test`, { token: owner.token }))
        .status,
    ).toBe(202);
    expect(
      (await call(app, 'POST', `${base()}/channels/${discordId}/test`, { token: owner.token })).json
        .code,
    ).toBe('RATE_LIMITED');
    const hist = await call(app, 'GET', `${base()}/deliveries`, { token: owner.token });
    expect(hist.json.data[0]).toMatchObject({
      event: 'test',
      status: 'pending',
      channel_name: 'Ops',
    });
  });

  it('updates filters and can disable', async () => {
    const res = await call(app, 'PATCH', `${base()}/channels/${discordId}`, {
      token: owner.token,
      body: { notify_on: ['incident_opened'], monitor_ids: [monitorId], enabled: false },
    });
    expect(res.json).toMatchObject({
      notify_on: ['incident_opened'],
      monitor_ids: [monitorId],
      enabled: false,
    });
    expect(
      (
        await call(app, 'PATCH', `${base()}/channels/${discordId}`, {
          token: owner.token,
          body: { enabled: true, monitor_ids: null },
        })
      ).json.monitor_ids,
    ).toBeNull();
  });
});

describe('incidents', () => {
  let incidentId: string;
  it('members open, acknowledge, annotate, assign and resolve; the timeline records it', async () => {
    const res = await call(app, 'POST', `${base()}/incidents`, {
      token: member.token,
      body: { title: 'Checkout errors', monitor_id: monitorId, body: 'Customers report 500s' },
    });
    expect(res.status).toBe(201);
    incidentId = res.json.id;
    expect(
      (
        await call(app, 'POST', `${base()}/incidents`, {
          token: member.token,
          body: { title: 'dup', monitor_id: monitorId },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call(app, 'POST', `${base()}/incidents/${incidentId}/acknowledge`, {
          token: member.token,
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await call(app, 'POST', `${base()}/incidents/${incidentId}/events`, {
          token: member.token,
          body: { body: 'Rolled back', public: true },
        })
      ).status,
    ).toBe(201);
    const upd = await call(app, 'PATCH', `${base()}/incidents/${incidentId}`, {
      token: member.token,
      body: { assignee_id: owner.id, status: 'resolved' },
    });
    expect(upd.json).toMatchObject({ status: 'resolved', assignee_email: owner.email });
    expect(upd.json.resolved_at).toBeTruthy();
    const one = await call(app, 'GET', `${base()}/incidents/${incidentId}`, {
      token: member.token,
    });
    expect(one.json.events.map((e: { kind: string }) => e.kind)).toEqual([
      'opened',
      'acknowledged',
      'note',
      'resolved',
      'assigned',
    ]);
    expect(one.json.incident.acknowledged_by_email).toBe(member.email);
  });

  it('postmortem, filters and isolation', async () => {
    expect(
      (
        await call(app, 'PUT', `${base()}/incidents/${incidentId}/postmortem`, {
          token: member.token,
          body: { body: '# What happened\n<script>x</script>' },
        })
      ).status,
    ).toBe(204);
    expect(
      (await call(app, 'GET', `${base()}/incidents?status=open`, { token: member.token })).json
        .data,
    ).toHaveLength(0);
    expect(
      (await call(app, 'GET', `${base()}/incidents?status=resolved`, { token: member.token })).json
        .data[0].postmortem,
    ).toContain('<script>');
    expect(
      (await call(app, 'GET', `${base()}/incidents/${incidentId}`, { token: outsider.token }))
        .status,
    ).toBe(404);
  });

  it('serves 30-day rollup series', async () => {
    await sql`insert into public.monitor_rollups_hourly (monitor_id, hour, checks, failures, ok_count, sum_ms, max_ms)
              values (${monitorId}, date_trunc('hour', now()) - interval '2 days', 12, 2, 10, 1500, 300)`;
    const s = await call(app, 'GET', `${base()}/monitors/${monitorId}/series?range=30d`, {
      token: member.token,
    });
    expect(s.json.data).toEqual([
      expect.objectContaining({ checks: 12, failures: 2, avg_ms: 150, max_ms: 300 }),
    ]);
  });
});
