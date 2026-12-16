import { createRoute, z } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import {
  AGENT_LIMITS,
  AGENT_TOKEN_RE,
  agentBatchSchema,
  createAgentSchema,
  updateAgentSchema,
  type Agent,
  type AgentMetricPoint,
} from '@cloudpulse/shared';
import type { AppDeps } from '../app';
import { newRouter } from '../app';
import type { Tx } from '../lib/db';
import { requireRole } from '../lib/guards';
import { AppError } from '../lib/problem';
import { commonErrors, OrgIdParam, problem, security } from './schemas';

const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const AgentSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    token_prefix: z.string(),
    status: z.enum(['online', 'offline', 'never_seen', 'revoked']),
    revoked_at: z.string().nullable(),
    last_seen_at: z.string().nullable(),
    version: z.string().nullable(),
    hostname: z.string().nullable(),
    os: z.string().nullable(),
    platform: z.string().nullable(),
    arch: z.string().nullable(),
    health: z
      .object({ buffered: z.number(), dropped: z.number(), last_error: z.string().nullable() })
      .nullable(),
    last_sample: z.record(z.string(), z.unknown()).nullable(),
    cpu_alert_pct: z.number().int().nullable(),
    mem_alert_pct: z.number().int().nullable(),
    disk_alert_pct: z.number().int().nullable(),
    offline_after_s: z.number().int().nullable(),
    open_incidents: z.number().int(),
    created_at: z.string(),
  })
  .openapi('Agent');

const PointSchema = z
  .object({
    t: z.string(),
    cpu_avg: z.number().nullable(),
    cpu_max: z.number().nullable(),
    mem_avg: z.number().nullable(),
    disk_max: z.number().nullable(),
    net_rx_avg: z.number().nullable(),
    net_tx_avg: z.number().nullable(),
  })
  .openapi('AgentMetricPoint');

const AgentParams = OrgIdParam.extend({
  agentId: z
    .string()
    .uuid()
    .openapi({ param: { name: 'agentId', in: 'path' } }),
});

function selectAgents(tx: Tx, orgId: string, id?: string) {
  return tx<Agent[]>`
    select a.id, a.name, a.token_prefix,
           case when a.revoked_at is not null then 'revoked'
                when a.last_seen_at is null then 'never_seen'
                when a.last_seen_at < now() - make_interval(secs => coalesce(a.offline_after_s, 900)) then 'offline'
                else 'online' end as status,
           ${tx.unsafe(iso('a.revoked_at'))} as revoked_at, ${tx.unsafe(iso('a.last_seen_at'))} as last_seen_at,
           a.version, a.hostname, a.os, a.platform, a.arch, a.health, a.last_sample,
           a.cpu_alert_pct, a.mem_alert_pct, a.disk_alert_pct, a.offline_after_s,
           (select count(*)::int from public.incidents i where i.agent_id = a.id and i.status <> 'resolved') as open_incidents,
           ${tx.unsafe(iso('a.created_at'))} as created_at
    from public.agents a where a.org_id = ${orgId} ${id ? tx`and a.id = ${id}` : tx``}
    order by a.revoked_at nulls first, a.name`;
}

/** Org-scoped agent management under /v1. */
export function agentRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/agents',
      tags: ['Agents'],
      summary: 'List server agents',
      security,
      request: { params: OrgIdParam },
      responses: {
        200: {
          description: 'Agents',
          content: { 'application/json': { schema: z.object({ data: z.array(AgentSchema) }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const rows = await c
        .get('db')
        .asUser(c.get('user'), (tx) => selectAgents(tx, c.get('orgId')));
      return c.json({ data: [...rows] }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/agents',
      tags: ['Agents'],
      summary: 'Register an agent (admin). The token is returned once.',
      security,
      request: {
        params: OrgIdParam,
        body: { required: true, content: { 'application/json': { schema: createAgentSchema } } },
      },
      responses: {
        201: {
          description: 'Created',
          content: {
            'application/json': { schema: z.object({ agent: AgentSchema, token: z.string() }) },
          },
        },
        409: problem('Agent limit reached or name taken'),
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { name } = c.req.valid('json');
      const orgId = c.get('orgId');
      const out = await c.get('db').asUser(c.get('user'), async (tx) => {
        const [created] = await tx<{ id: string; token: string }[]>`
          select * from app.create_agent(${orgId}, ${name})`;
        const [agent] = await selectAgents(tx, orgId, created!.id);
        return { agent: agent!, token: created!.token };
      });
      return c.json(out, 201);
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/agents/{agentId}',
      tags: ['Agents'],
      summary: 'Get an agent',
      security,
      request: { params: AgentParams },
      responses: {
        200: { description: 'Agent', content: { 'application/json': { schema: AgentSchema } } },
        ...commonErrors,
      },
    }),
    async (c) => {
      const { agentId } = c.req.valid('param');
      const [row] = await c
        .get('db')
        .asUser(c.get('user'), (tx) => selectAgents(tx, c.get('orgId'), agentId));
      if (!row) throw new AppError('NOT_FOUND', 'Agent not found.');
      return c.json(row, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'patch',
      path: '/orgs/{orgId}/agents/{agentId}',
      tags: ['Agents'],
      summary: 'Rename an agent or change its alert thresholds (admin). null disables an alert.',
      security,
      request: {
        params: AgentParams,
        body: { required: true, content: { 'application/json': { schema: updateAgentSchema } } },
      },
      responses: {
        200: { description: 'Updated', content: { 'application/json': { schema: AgentSchema } } },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { agentId } = c.req.valid('param');
      const spec = c.req.valid('json');
      const orgId = c.get('orgId');
      const row = await c.get('db').asUser(c.get('user'), async (tx) => {
        await tx`select app.update_agent(${orgId}, ${agentId}, ${tx.json(spec)})`;
        const [a] = await selectAgents(tx, orgId, agentId);
        return a!;
      });
      return c.json(row, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/agents/{agentId}/revoke',
      tags: ['Agents'],
      summary: 'Revoke the agent token (admin). The agent stops uploading; history stays.',
      security,
      request: { params: AgentParams },
      responses: { 204: { description: 'Revoked' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { agentId } = c.req.valid('param');
      await c
        .get('db')
        .asUser(c.get('user'), (tx) => tx`select app.revoke_agent(${c.get('orgId')}, ${agentId})`);
      return c.body(null, 204);
    },
  );

  r.openapi(
    createRoute({
      method: 'delete',
      path: '/orgs/{orgId}/agents/{agentId}',
      tags: ['Agents'],
      summary: 'Delete an agent and its metrics (admin)',
      security,
      request: { params: AgentParams },
      responses: { 204: { description: 'Deleted' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { agentId } = c.req.valid('param');
      await c
        .get('db')
        .asUser(c.get('user'), (tx) => tx`select app.delete_agent(${c.get('orgId')}, ${agentId})`);
      return c.body(null, 204);
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/agents/{agentId}/metrics',
      tags: ['Agents'],
      summary: 'Bucketed CPU, memory, disk and network for charts',
      description:
        '24h uses 15-minute buckets and 7d 1-hour buckets from raw samples; 30d uses daily buckets from hourly rollups.',
      security,
      request: {
        params: AgentParams,
        query: z.object({ range: z.enum(['24h', '7d', '30d']).default('24h') }),
      },
      responses: {
        200: {
          description: 'Series',
          content: { 'application/json': { schema: z.object({ data: z.array(PointSchema) }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const { agentId } = c.req.valid('param');
      const { range } = c.req.valid('query');
      const orgId = c.get('orgId');
      if (range === '30d') {
        const rows = await c.get('db').asUser(
          c.get('user'),
          (tx) => tx<AgentMetricPoint[]>`
            select ${tx.unsafe(iso("date_trunc('day', h.hour)"))} as t,
                   (sum(h.cpu_avg * h.samples) / nullif(sum(h.samples), 0))::float8 as cpu_avg, max(h.cpu_max)::float8 as cpu_max,
                   (sum(h.mem_avg * h.samples) / nullif(sum(h.samples), 0))::float8 as mem_avg, max(h.disk_max)::float8 as disk_max,
                   avg(h.net_rx_avg)::float8 as net_rx_avg, avg(h.net_tx_avg)::float8 as net_tx_avg
            from public.agent_metrics_hourly h
            join public.agents a on a.id = h.agent_id and a.org_id = ${orgId}
            where h.agent_id = ${agentId} and h.hour > now() - interval '30 days'
            group by 1 order by 1`,
        );
        return c.json({ data: [...rows] }, 200);
      }
      const bucket = range === '24h' ? '15 minutes' : '1 hour';
      const span = range === '24h' ? '24 hours' : '7 days';
      const rows = await c.get('db').asUser(
        c.get('user'),
        (tx) => tx<AgentMetricPoint[]>`
          select ${tx.unsafe(iso('b'))} as t, avg(m.cpu_pct)::float8 as cpu_avg, max(m.cpu_pct)::float8 as cpu_max,
                 avg(m.mem_pct)::float8 as mem_avg, max(m.disk_pct)::float8 as disk_max,
                 avg(m.net_rx_bps)::float8 as net_rx_avg, avg(m.net_tx_bps)::float8 as net_tx_avg
          from public.agent_metrics m
          join public.agents a on a.id = m.agent_id and a.org_id = ${orgId}
          cross join lateral date_bin(${bucket}::interval, m.ts, timestamptz '2000-01-01') as b
          where m.agent_id = ${agentId} and m.ts > now() - ${span}::interval
          group by b order by b`,
      );
      return c.json({ data: [...rows] }, 200);
    },
  );

  return r;
}

/**
 * Agent ingest: `POST /agent/metrics` with `Authorization: Agent cpa_<prefix>_<secret>`.
 * Outside /v1 (no user session). 64 KB body cap, ≤30 samples, one accepted upload per ~minute per
 * agent (the database enforces it), replays are idempotent on (agent, ts).
 */
export function agentIngestRoutes(deps: AppDeps) {
  const r = newRouter();
  r.use(
    '/agent/metrics',
    bodyLimit({
      maxSize: AGENT_LIMITS.maxBodyBytes,
      onError: () => {
        throw new AppError('VALIDATION', `Body larger than ${AGENT_LIMITS.maxBodyBytes} bytes.`);
      },
    }),
  );
  r.openapi(
    createRoute({
      method: 'post',
      path: '/agent/metrics',
      tags: ['Agents'],
      summary: 'Upload a batch of samples (agent token auth)',
      security: [{ agent: [] }],
      request: {
        body: { required: true, content: { 'application/json': { schema: agentBatchSchema } } },
      },
      responses: {
        202: {
          description: 'Accepted',
          content: {
            'application/json': {
              schema: z.object({
                accepted: z.number().int(),
                duplicates: z.number().int(),
                next_upload_after_s: z.number().int(),
              }),
            },
          },
        },
        401: problem('Unknown token'),
        403: problem('Token revoked: stop uploading'),
        422: problem('Validation error'),
        429: problem('Too soon or rate limited'),
      },
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store');
      const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
      if (!(await deps.getRateLimiter(c.env).allow('write', `agent:${ip}`))) {
        c.header('Retry-After', '60');
        throw new AppError('RATE_LIMITED', 'Too many uploads from this address.');
      }
      const m = /^Agent\s+(\S+)$/.exec(c.req.header('authorization') ?? '');
      const parts = m?.[1] ? AGENT_TOKEN_RE.exec(m[1]) : null;
      if (!parts)
        throw new AppError(
          'UNAUTHENTICATED',
          'Send the agent token as "Authorization: Agent cpa_…".',
        );
      const batch = c.req.valid('json');
      const [row] = await c.get('db').asAnon(
        (tx) => tx<
          { status: string; accepted: number; duplicates: number; next_upload_after_s: number }[]
        >`
          select * from app.ingest_agent_metrics(${parts[1]!}, ${parts[2]!}, ${tx.json(batch)})`,
      );
      switch (row?.status) {
        case 'ok':
          return c.json(
            {
              accepted: row.accepted,
              duplicates: row.duplicates,
              next_upload_after_s: row.next_upload_after_s,
            },
            202,
          );
        case 'revoked':
          throw new AppError('FORBIDDEN', 'This agent token was revoked.');
        case 'too_soon':
          c.header('Retry-After', String(row.next_upload_after_s));
          throw new AppError('RATE_LIMITED', 'Upload at most once a minute.');
        default:
          throw new AppError('UNAUTHENTICATED', 'Unknown agent token.');
      }
    },
  );
  return r;
}
