import { createRoute, z } from '@hono/zod-openapi';
import type { DashboardSummary, MonitorState } from '@cloudpulse/shared';
import { newRouter } from '../app';
import { commonErrors, OrgIdParam, security } from './schemas';

const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const SummarySchema = z
  .object({
    counts: z.record(z.string(), z.number().int()),
    total: z.number().int(),
    uptime_24h: z.number().nullable(),
    avg_ms_24h: z.number().nullable(),
    recent_failures: z.array(
      z.object({
        monitor_id: z.string(),
        monitor_name: z.string(),
        scheduled_for: z.string(),
        checked_at: z.string(),
        ok: z.boolean(),
        degraded: z.boolean(),
        status_code: z.number().int().nullable(),
        response_ms: z.number().int().nullable(),
        error_category: z.number().int(),
      }),
    ),
    limits: z.object({ monitors: z.number().int(), used: z.number().int() }),
  })
  .openapi('DashboardSummary');

export function dashboardRoutes() {
  const r = newRouter();
  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/dashboard',
      tags: ['Dashboard'],
      summary: 'Organization overview: state counts, 24-hour uptime and recent failures',
      security,
      request: { params: OrgIdParam },
      responses: {
        200: { description: 'Summary', content: { 'application/json': { schema: SummarySchema } } },
        ...commonErrors,
      },
    }),
    async (c) => {
      const orgId = c.get('orgId');
      const summary = await c.get('db').asUser(c.get('user'), async (tx) => {
        const states = await tx<{ state: MonitorState; n: number }[]>`
          select state, count(*)::int as n from public.monitors where org_id = ${orgId} group by state`;
        const [agg] = await tx<{ uptime: number | null; avg_ms: number | null }[]>`
          select round(100.0 * count(*) filter (where r.ok) / nullif(count(*), 0), 3)::float8 as uptime,
                 round(avg(r.response_ms) filter (where r.ok))::float8 as avg_ms
          from public.check_results r join public.monitors m on m.id = r.monitor_id
          where m.org_id = ${orgId} and r.scheduled_for > now() - interval '24 hours'`;
        const failures = await tx<DashboardSummary['recent_failures']>`
          select r.monitor_id, m.name as monitor_name, ${tx.unsafe(iso('r.scheduled_for'))} as scheduled_for,
                 ${tx.unsafe(iso('r.checked_at'))} as checked_at, r.ok, r.degraded, r.status_code, r.response_ms, r.error_category
          from public.check_results r join public.monitors m on m.id = r.monitor_id
          where m.org_id = ${orgId} and not r.ok and r.scheduled_for > now() - interval '7 days'
          order by r.scheduled_for desc limit 10`;
        const [limit] = await tx<{ n: number }[]>`
          select coalesce((p.limits ->> 'monitors')::int, 5) as n
          from public.subscriptions s join public.plans p on p.id = s.plan_id where s.org_id = ${orgId}`;
        const counts: Record<MonitorState, number> = {
          pending: 0,
          up: 0,
          degraded: 0,
          down: 0,
          paused: 0,
        };
        for (const s of states) counts[s.state] = s.n;
        const total = states.reduce((a, s) => a + s.n, 0);
        return {
          counts,
          total,
          uptime_24h: agg?.uptime ?? null,
          avg_ms_24h: agg?.avg_ms ?? null,
          recent_failures: [...failures],
          limits: { monitors: limit?.n ?? 5, used: total },
        } satisfies DashboardSummary;
      });
      return c.json(summary, 200);
    },
  );
  return r;
}
