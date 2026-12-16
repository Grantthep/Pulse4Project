import { encryptSecret, importSecretKey } from '@cloudpulse/core';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { inject } from 'vitest';
import { createWorkerDb, type WorkerDb } from '../src/db';
import { dispatch } from '../src/dispatch';
import { dispatchNotifications } from '../src/notifications';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => 255 - i)));
const HOOK =
  'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJ_-0123456789';

let admin: postgres.Sql;
let db: WorkerDb;
let org: string;
let uid: string;
let monitorId: string;
let channelId: string;

async function asUser<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return (await admin.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: 'authenticated' })}, true)`;
    await tx.unsafe('set local role authenticated');
    return fn(tx);
  })) as T;
}

beforeAll(async () => {
  admin = postgres(inject('adminDatabaseUrl'), { max: 1, onnotice: () => {} });
  db = createWorkerDb(inject('workerDatabaseUrl'));
  const [u] = await admin<
    { id: string }[]
  >`insert into auth.users (email) values ('alerts@mysite.com') returning id`;
  uid = u!.id;
  const key = await importSecretKey(KEY);
  ({ org, monitorId, channelId } = await asUser(async (tx) => {
    const [o] = await tx<
      { id: string }[]
    >`select app.create_organization('Alerts', 'alerts-org') as id`;
    const [d] = await tx<
      { id: string }[]
    >`select id from app.create_domain(${o!.id}, 'alerts.dev', 'dns_txt')`;
    await tx`select app.record_domain_check(${o!.id}, ${d!.id}, true, null)`;
    const [m] = await tx<
      { id: string }[]
    >`select id from app.create_monitor(${o!.id}, ${tx.json({ name: 'Shop', type: 'http', url: 'https://shop.alerts.dev/', host: 'shop.alerts.dev', failure_threshold: 1, recovery_threshold: 1 })})`;
    const ct = await encryptSecret(key, HOOK, o!.id);
    const [c] = await tx<
      { id: string }[]
    >`select id from app.create_channel(${o!.id}, 'discord', 'Ops', ${ct}, '…6789', null, null)`;
    return { org: o!.id, monitorId: m!.id, channelId: c!.id };
  }));
});

afterAll(async () => {
  await db.close();
  await admin.end();
});

const opts = (f: typeof fetch, logs: string[] = []) => ({
  limit: 4,
  appOrigin: 'https://app.test',
  channelSecretKey: KEY,
  telegramBotToken: 'TG-SECRET-TOKEN',
  fetch: f,
  log: (e: string, d: Record<string, unknown>) => logs.push(JSON.stringify({ e, ...d })),
});

describe('sign-up to alert, through the real worker functions', () => {
  it('a failing check opens an incident and a Discord alert is delivered; no secret is logged', async () => {
    const site = vi.fn(async () => new Response('', { status: 500 })) as unknown as typeof fetch;
    await dispatch(db, {
      shard: 0,
      maxChecks: 5,
      concurrency: 1,
      runner: 'n1',
      cron: 'c',
      fetch: site,
    });
    const [inc] = await admin<
      { status: string; cause: string }[]
    >`select status::text, cause from public.incidents where monitor_id = ${monitorId}`;
    expect(inc).toMatchObject({
      status: 'investigating',
      cause: 'Unexpected HTTP status (HTTP 500)',
    });

    const calls: { url: string; body: string }[] = [];
    const discord = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: String(init?.body) });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const logs: string[] = [];
    const out = await dispatchNotifications(db, opts(discord, logs));
    expect(out).toMatchObject({ sent: 1, failed: 0 });
    expect(calls[0]!.url).toBe(`${HOOK}?wait=true`);
    expect(calls[0]!.body).toContain('Shop is down');
    expect(logs.join('\n')).not.toContain('webhooks');
    expect(logs.join('\n')).not.toContain('TG-SECRET-TOKEN');
    const [d] = await admin<
      { status: string }[]
    >`select status::text from public.notification_deliveries where channel_id = ${channelId}`;
    expect(d!.status).toBe('sent');
  });

  it('recovery resolves the incident and sends the resolved alert', async () => {
    await admin`update public.monitors set next_run_at = now() - interval '1 second' where id = ${monitorId}`;
    await dispatch(db, {
      shard: 0,
      maxChecks: 5,
      concurrency: 1,
      runner: 'n2',
      cron: 'c',
      fetch: (async () => new Response('ok')) as typeof fetch,
    });
    const out = await dispatchNotifications(
      db,
      opts((async () => new Response('{}')) as typeof fetch),
    );
    expect(out.sent).toBe(1);
    const [inc] = await admin<
      { status: string }[]
    >`select status::text from public.incidents where monitor_id = ${monitorId}`;
    expect(inc!.status).toBe('resolved');
  });

  it('a 404 from Discord disables the channel', async () => {
    await asUser((tx) => tx`select app.send_test_notification(${org}, ${channelId})`);
    const out = await dispatchNotifications(
      db,
      opts((async () => new Response('', { status: 404 })) as typeof fetch),
    );
    expect(out.failed).toBe(1);
    const [c] = await admin<
      { enabled: boolean; disabled_reason: string }[]
    >`select enabled, disabled_reason from public.notification_channels where id = ${channelId}`;
    expect(c!.enabled).toBe(false);
    expect(c!.disabled_reason).toMatch(/404/);
  });

  it('a wrong encryption key does not leak and disables the channel', async () => {
    await admin`update public.notification_channels set enabled = true where id = ${channelId}`;
    await admin`delete from public.notification_deliveries`;
    await asUser((tx) => tx`select app.send_test_notification(${org}, ${channelId})`);
    const wrong = btoa(String.fromCharCode(...new Uint8Array(32)));
    const f = vi.fn();
    const out = await dispatchNotifications(db, {
      ...opts(f as unknown as typeof fetch),
      channelSecretKey: wrong,
    });
    expect(out.failed).toBe(1);
    expect(f).not.toHaveBeenCalled();
  });

  it('maintenance runs and reports', async () => {
    const out = await db.runMaintenance();
    expect(out).toHaveProperty('db_bytes');
    expect(out).toHaveProperty('rollup_rows');
    expect(out).toHaveProperty('agent_rollup_rows');
  });

  it('agent offline check runs as the worker role', async () => {
    expect(await db.checkAgentsOffline()).toBe(0);
  });
});
