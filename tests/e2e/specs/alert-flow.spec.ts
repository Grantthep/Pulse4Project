import { expect, test } from '@playwright/test';
import postgres from 'postgres';
import { createWorkerDb } from '../../../services/monitor/src/db.ts';
import { dispatch } from '../../../services/monitor/src/dispatch.ts';
import { dispatchNotifications } from '../../../services/monitor/src/notifications.ts';
import { AUTH_URL, CHANNEL_KEY, DB_URL, WEB_URL, WORKER_DB_URL } from '../env.ts';

const HOOK =
  'https://discord.com/api/webhooks/123456789012345678/e2eE2Ee2eE2Ee2eE2Ee2eE2Ee2eE2Ee2eE2E_-01';
const email = `grant-${Date.now()}@cloudpulse.test`;
const password = 'Sup3rSecretPass';

test('sign-up → monitor → incident → Discord alert → recovery', async ({ page }) => {
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const worker = createWorkerDb(WORKER_DB_URL);
  const sent: { url: string; body: string }[] = [];
  const discord = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: String(init?.body) });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  let siteStatus = 503;
  const site = (async () => new Response('', { status: siteStatus })) as typeof fetch;
  const tick = async () => {
    await sql`update public.monitors set next_run_at = now() - interval '1 second', lease_expires_at = null`;
    await dispatch(worker, {
      shard: 0,
      maxChecks: 12,
      concurrency: 5,
      runner: 'e2e',
      cron: '* * * * *',
      fetch: site,
    });
    return dispatchNotifications(worker, {
      limit: 4,
      appOrigin: WEB_URL,
      channelSecretKey: CHANNEL_KEY,
      fetch: discord,
    });
  };

  try {
    // 1. Sign up, confirm the email, sign in.
    await page.goto('/sign-up');
    await page.getByLabel('Name').fill('Grant');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('Check your email')).toBeVisible();
    await fetch(`${AUTH_URL}/__confirm`, { method: 'POST', body: JSON.stringify({ email }) });

    await page.goto('/sign-in');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    // 2. First organization.
    await expect(page.getByText('Create your first organization')).toBeVisible();
    await page.getByLabel('Name').fill('Grant Labs');
    await page.getByRole('button', { name: 'Create organization' }).click();
    await expect(page.getByRole('heading', { name: 'Grant Labs' })).toBeVisible();
    const orgId = new URL(page.url()).pathname.split('/')[3]!;

    // 3. Domain. DNS cannot be reached from the test, so mark it verified directly (the DoH check has unit tests).
    await page.getByRole('link', { name: 'Domains' }).first().click();
    await page.getByLabel('Domain').fill('grantlabs.dev');
    await page.getByRole('button', { name: 'Add domain' }).click();
    await expect(page.getByText('_cloudpulse-challenge.grantlabs.dev')).toBeVisible();
    await sql`update public.verified_domains set status = 'verified', verified_at = now() where org_id = ${orgId}`;

    // 4. Discord channel.
    await page.goto(`/app/orgs/${orgId}/notifications`);
    await page.getByLabel('Name').fill('#ops');
    await page.getByLabel('Webhook URL').fill(HOOK);
    await page.getByRole('button', { name: 'Add channel' }).click();
    await expect(page.getByText('Webhook …_-01')).toBeVisible();
    const [stored] = await sql<
      { secret_ciphertext: string }[]
    >`select secret_ciphertext from public.notification_channels`;
    expect(stored!.secret_ciphertext).not.toContain('discord');

    // 5. Monitor that goes down after one failure.
    await page.goto(`/app/orgs/${orgId}/monitors/new`);
    await page.getByLabel('Name').fill('Shop');
    await page.getByLabel('URL').fill('https://shop.grantlabs.dev/health');
    await page.getByLabel('Mark down after').selectOption('1');
    await page.getByRole('button', { name: 'Create monitor' }).click();
    await expect(page.getByRole('heading', { name: 'Shop' })).toBeVisible();

    // 6. The cron Worker code runs a failing check and sends the alert.
    const n1 = await tick();
    expect(n1.sent).toBe(1);
    expect(sent[0]!.url).toBe(`${HOOK}?wait=true`);
    expect(sent[0]!.body).toContain('Shop is down');
    expect(sent[0]!.body).toContain('Unexpected HTTP status (HTTP 503)');

    await page.goto(`/app/orgs/${orgId}/incidents`);
    await page.getByRole('link', { name: 'Shop is down' }).click();
    await expect(page.getByText('Unexpected HTTP status (HTTP 503)').first()).toBeVisible();
    await page.getByRole('button', { name: 'Acknowledge' }).click();
    await expect(page.getByText(/Acknowledged/).first()).toBeVisible();

    await page.goto(`/app/orgs/${orgId}/notifications`);
    await expect(page.getByRole('cell', { name: 'Incident opened' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Sent' })).toBeVisible();

    // 7. Recovery resolves the incident (default: 2 successes) and sends the resolved alert.
    siteStatus = 200;
    await tick();
    const n3 = await tick();
    expect(n3.sent).toBe(1);
    expect(sent[1]!.body).toContain('Shop is back up');
    await page.goto(`/app/orgs/${orgId}`);
    await expect(page.getByText('No open incidents')).toBeVisible();
    await expect(page.getByText('Up', { exact: true }).first()).toBeVisible();
  } finally {
    await worker.close();
    await sql.end();
  }
});
