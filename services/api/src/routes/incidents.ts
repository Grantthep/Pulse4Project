import { createRoute, z } from '@hono/zod-openapi';
import { newRouter } from '../app';
import type { Tx } from '../lib/db';
import { requireRole } from '../lib/guards';
import { AppError } from '../lib/problem';
import { commonErrors, OrgIdParam, problem, security } from './schemas';

const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const Status = z.enum(['investigating', 'identified', 'monitoring', 'resolved']);
const Severity = z.enum(['minor', 'major', 'critical']);

const IncidentSchema = z
  .object({
    id: z.string().uuid(),
    monitor_id: z.string().uuid().nullable(),
    monitor_name: z.string().nullable(),
    title: z.string(),
    status: Status,
    severity: Severity,
    auto: z.boolean(),
    cause: z.string().nullable(),
    started_at: z.string(),
    acknowledged_at: z.string().nullable(),
    acknowledged_by_email: z.string().nullable(),
    assignee_id: z.string().uuid().nullable(),
    assignee_email: z.string().nullable(),
    resolved_at: z.string().nullable(),
    postmortem: z.string().nullable(),
  })
  .openapi('Incident');

const EventSchema = z
  .object({
    id: z.number().int(),
    kind: z.string(),
    body: z.string().nullable(),
    public: z.boolean(),
    actor_email: z.string().nullable(),
    created_at: z.string(),
  })
  .openapi('IncidentEvent');

const IncidentParams = OrgIdParam.extend({
  incidentId: z
    .string()
    .uuid()
    .openapi({ param: { name: 'incidentId', in: 'path' } }),
});

export type IncidentRow = z.infer<typeof IncidentSchema>;

export function selectIncidents(
  tx: Tx,
  orgId: string,
  f: { id?: string; status?: 'open' | 'resolved'; monitorId?: string; limit?: number },
) {
  return tx<IncidentRow[]>`
    select i.id, i.monitor_id, m.name as monitor_name, i.title, i.status, i.severity, i.auto, i.cause,
           ${tx.unsafe(iso('i.started_at'))} as started_at, ${tx.unsafe(iso('i.acknowledged_at'))} as acknowledged_at,
           ack.email::text as acknowledged_by_email, i.assignee_id, asg.email::text as assignee_email,
           ${tx.unsafe(iso('i.resolved_at'))} as resolved_at, i.postmortem
    from public.incidents i
    left join public.monitors m on m.id = i.monitor_id
    left join public.profiles ack on ack.id = i.acknowledged_by
    left join public.profiles asg on asg.id = i.assignee_id
    where i.org_id = ${orgId}
      ${f.id ? tx`and i.id = ${f.id}` : tx``}
      ${f.status === 'open' ? tx`and i.status <> 'resolved'` : f.status === 'resolved' ? tx`and i.status = 'resolved'` : tx``}
      ${f.monitorId ? tx`and i.monitor_id = ${f.monitorId}` : tx``}
    order by (i.status = 'resolved'), i.started_at desc
    limit ${f.limit ?? 100}`;
}

export function incidentRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/incidents',
      tags: ['Incidents'],
      summary: 'List incidents, open first',
      security,
      request: {
        params: OrgIdParam,
        query: z.object({
          status: z.enum(['open', 'resolved']).optional(),
          monitor_id: z.string().uuid().optional(),
          limit: z.coerce.number().int().min(1).max(200).default(100),
        }),
      },
      responses: {
        200: {
          description: 'Incidents',
          content: { 'application/json': { schema: z.object({ data: z.array(IncidentSchema) }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const q = c.req.valid('query');
      const rows = await c.get('db').asUser(c.get('user'), (tx) =>
        selectIncidents(tx, c.get('orgId'), {
          status: q.status,
          monitorId: q.monitor_id,
          limit: q.limit,
        }),
      );
      return c.json({ data: [...rows] }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/incidents',
      tags: ['Incidents'],
      summary: 'Open an incident manually (member)',
      security,
      request: {
        params: OrgIdParam,
        body: {
          required: true,
          content: {
            'application/json': {
              schema: z.object({
                title: z.string().trim().min(1).max(200),
                severity: Severity.default('major'),
                monitor_id: z.string().uuid().nullable().optional(),
                body: z.string().trim().max(5000).optional(),
              }),
            },
          },
        },
      },
      responses: {
        201: {
          description: 'Created',
          content: { 'application/json': { schema: IncidentSchema } },
        },
        409: problem('Monitor already has an open incident'),
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'member');
      const b = c.req.valid('json');
      const row = await c.get('db').asUser(c.get('user'), async (tx) => {
        const [x] = await tx<{ id: string }[]>`
          select app.create_incident(${c.get('orgId')}, ${b.title}, ${b.severity}, ${b.monitor_id ?? null}, ${b.body ?? null}) as id`;
        const [i] = await selectIncidents(tx, c.get('orgId'), { id: x!.id });
        return i!;
      });
      return c.json(row, 201);
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/incidents/{incidentId}',
      tags: ['Incidents'],
      summary: 'Incident with its timeline',
      security,
      request: { params: IncidentParams },
      responses: {
        200: {
          description: 'Incident',
          content: {
            'application/json': {
              schema: z.object({ incident: IncidentSchema, events: z.array(EventSchema) }),
            },
          },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const { incidentId } = c.req.valid('param');
      const out = await c.get('db').asUser(c.get('user'), async (tx) => {
        const [incident] = await selectIncidents(tx, c.get('orgId'), { id: incidentId });
        if (!incident) throw new AppError('NOT_FOUND', 'Incident not found.');
        const events = await tx<z.infer<typeof EventSchema>[]>`
          select e.id::int as id, e.kind, e.body, e.public, p.email::text as actor_email, ${tx.unsafe(iso('e.created_at'))} as created_at
          from public.incident_events e left join public.profiles p on p.id = e.actor_id
          where e.incident_id = ${incidentId} and e.org_id = ${c.get('orgId')}
          order by e.id`;
        return { incident, events: [...events] };
      });
      return c.json(out, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'patch',
      path: '/orgs/{orgId}/incidents/{incidentId}',
      tags: ['Incidents'],
      summary: 'Change title, severity, status or assignee (member)',
      security,
      request: {
        params: IncidentParams,
        body: {
          required: true,
          content: {
            'application/json': {
              schema: z
                .object({
                  title: z.string().trim().min(1).max(200),
                  severity: Severity,
                  status: Status,
                  assignee_id: z.string().uuid().nullable(),
                })
                .partial()
                .refine((v) => Object.keys(v).length > 0, { message: 'Send at least one field.' }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Updated',
          content: { 'application/json': { schema: IncidentSchema } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'member');
      const { incidentId } = c.req.valid('param');
      const spec = c.req.valid('json');
      const row = await c.get('db').asUser(c.get('user'), async (tx) => {
        await tx`select app.update_incident(${c.get('orgId')}, ${incidentId}, ${tx.json(spec as never)})`;
        const [i] = await selectIncidents(tx, c.get('orgId'), { id: incidentId });
        return i!;
      });
      return c.json(row, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/incidents/{incidentId}/acknowledge',
      tags: ['Incidents'],
      summary: 'Acknowledge (member)',
      security,
      request: { params: IncidentParams },
      responses: { 204: { description: 'Acknowledged' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'member');
      const { incidentId } = c.req.valid('param');
      await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx`select app.acknowledge_incident(${c.get('orgId')}, ${incidentId})`,
        );
      return c.body(null, 204);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/incidents/{incidentId}/events',
      tags: ['Incidents'],
      summary: 'Add a note; public notes are the ones status pages will show (member)',
      security,
      request: {
        params: IncidentParams,
        body: {
          required: true,
          content: {
            'application/json': {
              schema: z.object({
                body: z.string().trim().min(1).max(5000),
                public: z.boolean().default(false),
              }),
            },
          },
        },
      },
      responses: {
        201: {
          description: 'Added',
          content: { 'application/json': { schema: z.object({ id: z.number().int() }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'member');
      const { incidentId } = c.req.valid('param');
      const b = c.req.valid('json');
      const [row] = await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) =>
            tx<
              { id: number }[]
            >`select app.add_incident_note(${c.get('orgId')}, ${incidentId}, ${b.body}, ${b.public})::int as id`,
        );
      return c.json({ id: row!.id }, 201);
    },
  );

  r.openapi(
    createRoute({
      method: 'put',
      path: '/orgs/{orgId}/incidents/{incidentId}/postmortem',
      tags: ['Incidents'],
      summary: 'Save the postmortem (plain text / Markdown source, rendered as text)',
      security,
      request: {
        params: IncidentParams,
        body: {
          required: true,
          content: { 'application/json': { schema: z.object({ body: z.string().max(20000) }) } },
        },
      },
      responses: { 204: { description: 'Saved' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'member');
      const { incidentId } = c.req.valid('param');
      const { body } = c.req.valid('json');
      await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx`select app.set_postmortem(${c.get('orgId')}, ${incidentId}, ${body})`,
        );
      return c.body(null, 204);
    },
  );

  return r;
}
