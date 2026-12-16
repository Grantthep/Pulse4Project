import { expect, test } from '@playwright/test';
import postgres from 'postgres';
import { DB_URL } from '../env.ts';

/**
 * Status page privacy, end to end: data is created through the real database functions, then the
 * public page is opened without signing in and its rendered HTML is checked for internal details.
 */
test('public status page shows only what was chosen to be public', async ({ page }) => {
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const slug = `e2e-status-${Date.now().toString(36)}`;
  try {
    await sql.begin(async (tx) => {
      const [u] = await tx<{ id: string }[]>`
        insert into auth.users (email) values (${`status-${Date.now()}@cloudpulse.test`}) returning id`;
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: u!.id, role: 'authenticated' })}, true)`;
      await tx.unsafe('set local role authenticated');
      const [o] = await tx<
        { id: string }[]
      >`select app.create_organization('Status Org', ${slug}) as id`;
      const org = o!.id;
      const [d] = await tx<
        { id: string }[]
      >`select id from app.create_domain(${org}, 'hidden-internal.example', 'dns_txt')`;
      await tx`select app.record_domain_check(${org}, ${d!.id}, true, null)`;
      const [m] = await tx<{ id: string }[]>`select id from app.create_monitor(${org}, ${tx.json({
        name: 'Internal billing service',
        type: 'http',
        url: 'https://billing.hidden-internal.example/health?secret=1',
        host: 'billing.hidden-internal.example',
        failure_threshold: 1,
        recovery_threshold: 1,
      })})`;
      await tx`select id from app.create_monitor(${org}, ${tx.json({
        name: 'Unlisted admin',
        type: 'http',
        url: 'https://admin.hidden-internal.example/',
        host: 'admin.hidden-internal.example',
      })})`;
      const [p] = await tx<{ id: string }[]>`
        select app.create_status_page(${org}, ${tx.json({ slug, title: 'Status Org status' })}) as id`;
      await tx`select app.set_status_page_components(${org}, ${p!.id},
                 ${tx.json([{ monitor_id: m!.id, display_name: 'Payments' }])})`;
      await tx.unsafe('reset role');
      await tx`
        insert into public.check_results (monitor_id, scheduled_for, checked_at, ok, status_code, response_ms, error_category)
        values (${m!.id}, now() - interval '5 minutes', now(), false, 503, 4321, 5)`;
      await tx`update public.monitors set state = 'down' where id = ${m!.id}`;
      const [i] = await tx<{ id: string }[]>`
        insert into public.incidents (org_id, monitor_id, title, auto, cause)
        values (${org}, ${m!.id}, 'Internal billing service is down', true, 'Unexpected HTTP status (HTTP 503)') returning id`;
      await tx`insert into public.incident_events (incident_id, org_id, kind, body, public)
               values (${i!.id}, ${org}, 'note', 'PRIVATE: rotated the db password', false),
                      (${i!.id}, ${org}, 'note', 'We are investigating payment errors.', true)`;
      await tx.unsafe('set local role authenticated');
      await tx`select app.update_status_page(${org}, ${p!.id}, ${tx.json({ published: true })})`;
    });

    await page.goto(`/status/${slug}`);
    await expect(page.getByRole('heading', { name: 'Status Org status' })).toBeVisible();
    await expect(page.getByText('Major outage')).toBeVisible();
    await expect(page.getByText('Payments', { exact: true })).toBeVisible();
    await expect(page.getByText('We are investigating payment errors.')).toBeVisible();

    const html = await page.content();
    for (const s of [
      'hidden-internal',
      'secret=1',
      'Internal billing service',
      'Unlisted admin',
      'PRIVATE',
      'HTTP 503',
      '4321',
    ]) {
      expect(html, `public page must not contain "${s}"`).not.toContain(s);
    }

    await page.goto('/status/does-not-exist');
    await expect(page.getByText('There is no public status page at this address.')).toBeVisible();
  } finally {
    await sql.end();
  }
});
