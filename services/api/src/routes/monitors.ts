import { createRoute, z } from '@hono/zod-openapi';
import { checkUrl } from '@cloudpulse/core';
import {
  createMonitorSchema,
  updateMonitorSchema,
  type CheckResult,
  type Monitor,
  type MonitorStats,
  type SeriesPoint,
} from '@cloudpulse/shared';
import { newRouter } from '../app';
import type { Tx } from '../lib/db';
import { requireRole } from '../lib/guards';
import { AppError } from '../lib/problem';
import { commonErrors, OrgIdParam, problem, security } from './schemas';

const MonitorSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    type: z.enum(['http', 'keyword', 'heartbeat']),
    url: z.string().nullable(),
    host: z.string().nullable(),
    method: z.enum(['GET', 'HEAD']),
    expected_status_min: z.number().int(),
    expected_status_max: z.number().int(),
    keyword: z.string().nullable(),
    keyword_mode: z.enum(['present', 'absent']).nullable(),
    interval_s: z.number().int(),
    timeout_ms: z.number().int(),
    failure_threshold: z.number().int(),
    recovery_threshold: z.number().int(),
    latency_threshold_ms: z.number().int().nullable(),
    paused: z.boolean(),
    state: z.enum(['pending', 'up', 'degraded', 'down', 'paused']),
    state_changed_at: z.string(),
    needs_attention: z.boolean(),
    last_checked_at: z.string().nullable(),
    last_status_code: z.number().int().nullable(),
    last_response_ms: z.number().int().nullable(),
    last_error_category: z.number().int().nullable(),
    last_heartbeat_at: z.string().nullable(),
    next_run_at: z.string(),
    created_at: z.string(),
    uptime_24h: z.number().nullable(),
  })
  .openapi('Monitor');

const ResultSchema = z
  .object({
    scheduled_for: z.string(),
    checked_at: z.string(),
    ok: z.boolean(),
    degraded: z.boolean(),
    status_code: z.number().int().nullable(),
    response_ms: z.number().int().nullable(),
    error_category: z.number().int(),
  })
  .openapi('CheckResult');

const StatsSchema = z
  .object({
    uptime_24h: z.number().nullable(),
    uptime_7d: z.number().nullable(),
    avg_ms_24h: z.number().nullable(),
    p95_ms_24h: z.number().nullable(),
    checks_24h: z.number().int(),
  })
  .openapi('MonitorStats');

const SeriesSchema = z
  .object({
    t: z.string(),
    checks: z.number().int(),
    failures: z.number().int(),
    avg_ms: z.number().nullable(),
    max_ms: z.number().nullable(),
  })
  .openapi('SeriesPoint');

const MonitorParams = OrgIdParam.extend({
  monitorId: z
    .string()
    .uuid()
    .openapi({ param: { name: 'monitorId', in: 'path' } }),
});

const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export function selectMonitors(tx: Tx, orgId: string, id?: string) {
  return tx<Monitor[]>`
    select m.id, m.name, m.type, m.url, m.host::text as host, m.method, m.expected_status_min, m.expected_status_max,
           m.keyword, m.keyword_mode, m.interval_s, m.timeout_ms, m.failure_threshold, m.recovery_threshold,
           m.latency_threshold_ms, m.paused, m.state, ${tx.unsafe(iso('m.state_changed_at'))} as state_changed_at,
           m.needs_attention, ${tx.unsafe(iso('m.last_checked_at'))} as last_checked_at, m.last_status_code,
           m.last_response_ms, m.last_error_category, ${tx.unsafe(iso('m.last_heartbeat_at'))} as last_heartbeat_at,
           ${tx.unsafe(iso('m.next_run_at'))} as next_run_at, ${tx.unsafe(iso('m.created_at'))} as created_at,
           (select round(100.0 * count(*) filter (where r.ok) / nullif(count(*), 0), 3)::float8
              from public.check_results r
             where r.monitor_id = m.id and r.scheduled_for > now() - interval '24 hours') as uptime_24h
    from public.monitors m
    where m.org_id = ${orgId} ${id ? tx`and m.id = ${id}` : tx``}
    order by m.name`;
}

/** Validates the URL with the SSRF policy and returns the spec the database function expects. */
function withHost<T extends { url?: string }>(spec: T): T & { host?: string } {
  if (spec.url === undefined) return spec;
  const checked = checkUrl(spec.url);
  if (!checked.ok)
    throw new AppError('URL_POLICY', checked.message, [{ path: 'url', message: checked.message }]);
  return { ...spec, url: checked.url, host: checked.host };
}

export function monitorRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/monitors',
      tags: ['Monitors'],
      summary: 'List monitors with current state and 24-hour uptime',
      security,
      request: { params: OrgIdParam },
      responses: {
        200: {
          description: 'Monitors',
          content: { 'application/json': { schema: z.object({ data: z.array(MonitorSchema) }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const rows = await c
        .get('db')
        .asUser(c.get('user'), (tx) => selectMonitors(tx, c.get('orgId')));
      return c.json({ data: [...rows] }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/monitors',
      tags: ['Monitors'],
      summary: 'Create a monitor (member)',
      description:
        'HTTP and keyword monitors must target a host covered by a verified domain. Heartbeat monitors return their ping token once.',
      security,
      request: {
        params: OrgIdParam,
        body: { content: { 'application/json': { schema: createMonitorSchema } }, required: true },
      },
      responses: {
        201: {
          description: 'Created',
          content: {
            'application/json': {
              schema: z.object({ monitor: MonitorSchema, heartbeat_token: z.string().nullable() }),
            },
          },
        },
        409: problem('Domain not verified or limit reached'),
        503: problem('Beta capacity reached'),
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'member');
      const spec = withHost(c.req.valid('json') as { url?: string; type: string });
      const result = await c.get('db').asUser(c.get('user'), async (tx) => {
        const [created] = await tx<{ id: string; heartbeat_token: string | null }[]>`
          select * from app.create_monitor(${c.get('orgId')}, ${tx.json(spec as never)})`;
        const [m] = await selectMonitors(tx, c.get('orgId'), created!.id);
        return { monitor: m!, heartbeat_token: created!.heartbeat_token };
      });
      return c.json(result, 201);
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/monitors/{monitorId}',
      tags: ['Monitors'],
      summary: 'Get a monitor with uptime and latency statistics',
      security,
      request: { params: MonitorParams },
      responses: {
        200: {
          description: 'Monitor',
          content: {
            'application/json': {
              schema: z.object({ monitor: MonitorSchema, stats: StatsSchema }),
            },
          },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const { monitorId } = c.req.valid('param');
      const out = await c.get('db').asUser(c.get('user'), async (tx) => {
        const [m] = await selectMonitors(tx, c.get('orgId'), monitorId);
        if (!m) throw new AppError('NOT_FOUND', 'Monitor not found.');
        const [stats] = await tx<MonitorStats[]>`
          select
            round(100.0 * count(*) filter (where ok and scheduled_for > now() - interval '24 hours')
                  / nullif(count(*) filter (where scheduled_for > now() - interval '24 hours'), 0), 3)::float8 as uptime_24h,
            round(100.0 * count(*) filter (where ok) / nullif(count(*), 0), 3)::float8 as uptime_7d,
            round(avg(response_ms) filter (where ok and scheduled_for > now() - interval '24 hours'))::float8 as avg_ms_24h,
            (percentile_cont(0.95) within group (order by response_ms)
               filter (where ok and scheduled_for > now() - interval '24 hours'))::float8 as p95_ms_24h,
            (count(*) filter (where scheduled_for > now() - interval '24 hours'))::int as checks_24h
          from public.check_results
          where monitor_id = ${monitorId} and scheduled_for > now() - interval '7 days'`;
        return { monitor: m, stats: stats! };
      });
      return c.json(out, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'patch',
      path: '/orgs/{orgId}/monitors/{monitorId}',
      tags: ['Monitors'],
      summary: 'Update a monitor (member)',
      security,
      request: {
        params: MonitorParams,
        body: { content: { 'application/json': { schema: updateMonitorSchema } }, required: true },
      },
      responses: {
        200: { description: 'Updated', content: { 'application/json': { schema: MonitorSchema } } },
        409: problem('Domain not verified'),
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'member');
      const { monitorId } = c.req.valid('param');
      const body = c.req.valid('json');
      const spec = withHost(body);
      if (
        spec.expected_status_min !== undefined &&
        spec.expected_status_max !== undefined &&
        spec.expected_status_min > spec.expected_status_max
      ) {
        throw new AppError(
          'VALIDATION',
          'The lowest expected status must not be above the highest.',
        );
      }
      const m = await c.get('db').asUser(c.get('user'), async (tx) => {
        await tx`select app.update_monitor(${c.get('orgId')}, ${monitorId}, ${tx.json(spec as never)})`;
        const [row] = await selectMonitors(tx, c.get('orgId'), monitorId);
        return row!;
      });
      return c.json(m, 200);
    },
  );

  for (const action of ['pause', 'resume'] as const) {
    r.openapi(
      createRoute({
        method: 'post',
        path: `/orgs/{orgId}/monitors/{monitorId}/${action}`,
        tags: ['Monitors'],
        summary: action === 'pause' ? 'Pause a monitor (member)' : 'Resume a monitor (member)',
        security,
        request: { params: MonitorParams },
        responses: {
          200: {
            description: 'Monitor',
            content: { 'application/json': { schema: MonitorSchema } },
          },
          409: problem('Limit reached'),
          ...commonErrors,
        },
      }),
      async (c) => {
        requireRole(c, 'member');
        const { monitorId } = c.req.valid('param');
        const m = await c.get('db').asUser(c.get('user'), async (tx) => {
          await tx`select app.set_monitor_paused(${c.get('orgId')}, ${monitorId}, ${action === 'pause'})`;
          const [row] = await selectMonitors(tx, c.get('orgId'), monitorId);
          return row!;
        });
        return c.json(m, 200);
      },
    );
  }

  r.openapi(
    createRoute({
      method: 'delete',
      path: '/orgs/{orgId}/monitors/{monitorId}',
      tags: ['Monitors'],
      summary: 'Delete a monitor and its results (admin)',
      security,
      request: { params: MonitorParams },
      responses: { 204: { description: 'Deleted' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { monitorId } = c.req.valid('param');
      await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx`select app.delete_monitor(${c.get('orgId')}, ${monitorId})`,
        );
      return c.body(null, 204);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/monitors/{monitorId}/rotate-token',
      tags: ['Monitors'],
      summary: 'Issue a new heartbeat token (member). The old token stops working.',
      security,
      request: { params: MonitorParams },
      responses: {
        200: {
          description: 'New token',
          content: { 'application/json': { schema: z.object({ heartbeat_token: z.string() }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'member');
      const { monitorId } = c.req.valid('param');
      const [row] = await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) =>
            tx<
              { t: string }[]
            >`select app.rotate_heartbeat_token(${c.get('orgId')}, ${monitorId}) as t`,
        );
      return c.json({ heartbeat_token: row!.t }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/monitors/{monitorId}/results',
      tags: ['Monitors'],
      summary: 'Raw check results, newest first (7-day retention)',
      security,
      request: {
        params: MonitorParams,
        query: z.object({
          limit: z.coerce.number().int().min(1).max(200).default(50),
          before: z.string().datetime({ offset: true }).optional(),
          failures_only: z
            .enum(['true', 'false'])
            .optional()
            .transform((v) => v === 'true'),
        }),
      },
      responses: {
        200: {
          description: 'Results',
          content: {
            'application/json': {
              schema: z.object({ data: z.array(ResultSchema), next_before: z.string().nullable() }),
            },
          },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const { monitorId } = c.req.valid('param');
      const { limit, before, failures_only } = c.req.valid('query');
      const rows = await c.get('db').asUser(
        c.get('user'),
        (tx) => tx<(CheckResult & { cursor: string })[]>`
          select ${tx.unsafe(iso('r.scheduled_for'))} as scheduled_for, ${tx.unsafe(iso('r.checked_at'))} as checked_at,
                 r.ok, r.degraded, r.status_code, r.response_ms, r.error_category,
                 r.scheduled_for::text as cursor
          from public.check_results r
          join public.monitors m on m.id = r.monitor_id and m.org_id = ${c.get('orgId')}
          where r.monitor_id = ${monitorId}
            ${before ? tx`and r.scheduled_for < ${before}` : tx``}
            ${failures_only ? tx`and not r.ok` : tx``}
          order by r.scheduled_for desc
          limit ${limit + 1}`,
      );
      const page = rows.slice(0, limit).map(({ cursor: _c, ...rest }) => rest);
      const next = rows.length > limit ? page[page.length - 1]!.scheduled_for : null;
      return c.json({ data: page, next_before: next }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/monitors/{monitorId}/series',
      tags: ['Monitors'],
      summary: 'Bucketed response time and failures for charts',
      description:
        '24h uses 15-minute buckets and 7d 1-hour buckets from raw results; 30d uses hourly rollups.',
      security,
      request: {
        params: MonitorParams,
        query: z.object({ range: z.enum(['24h', '7d', '30d']).default('24h') }),
      },
      responses: {
        200: {
          description: 'Series',
          content: { 'application/json': { schema: z.object({ data: z.array(SeriesSchema) }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const { monitorId } = c.req.valid('param');
      const { range } = c.req.valid('query');
      if (range === '30d') {
        const rows = await c.get('db').asUser(
          c.get('user'),
          (tx) => tx<SeriesPoint[]>`
            select ${tx.unsafe(iso("date_trunc('day', h.hour)"))} as t, sum(h.checks)::int as checks, sum(h.failures)::int as failures,
                   round(sum(h.sum_ms)::numeric / nullif(sum(h.ok_count), 0))::float8 as avg_ms, max(h.max_ms)::float8 as max_ms
            from public.monitor_rollups_hourly h
            join public.monitors m on m.id = h.monitor_id and m.org_id = ${c.get('orgId')}
            where h.monitor_id = ${monitorId} and h.hour > now() - interval '30 days'
            group by 1 order by 1`,
        );
        return c.json({ data: [...rows] }, 200);
      }
      const bucket = range === '24h' ? '15 minutes' : '1 hour';
      const span = range === '24h' ? '24 hours' : '7 days';
      const rows = await c.get('db').asUser(
        c.get('user'),
        (tx) => tx<SeriesPoint[]>`
          select ${tx.unsafe(iso('b'))} as t, count(*)::int as checks,
                 (count(*) filter (where not r.ok))::int as failures,
                 round(avg(r.response_ms) filter (where r.ok))::float8 as avg_ms,
                 (max(r.response_ms) filter (where r.ok))::float8 as max_ms
          from public.check_results r
          join public.monitors m on m.id = r.monitor_id and m.org_id = ${c.get('orgId')}
          cross join lateral date_bin(${bucket}::interval, r.scheduled_for, timestamptz '2000-01-01') as b
          where r.monitor_id = ${monitorId} and r.scheduled_for > now() - ${span}::interval
          group by b order by b`,
      );
      return c.json({ data: [...rows] }, 200);
    },
  );

  return r;
}
