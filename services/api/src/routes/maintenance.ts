import { createRoute, z } from '@hono/zod-openapi';
import {
  createMaintenanceSchema,
  updateMaintenanceSchema,
  type MaintenanceWindow,
} from '@cloudpulse/shared';
import { newRouter } from '../app';
import type { Tx } from '../lib/db';
import { requireRole } from '../lib/guards';
import { AppError } from '../lib/problem';
import { commonErrors, OrgIdParam, security } from './schemas';
import { publicCache } from './status-pages';

const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const WindowSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string(),
    description: z.string().nullable(),
    starts_at: z.string(),
    ends_at: z.string(),
    public: z.boolean(),
    monitor_ids: z.array(z.string().uuid()),
    active: z.boolean(),
    created_at: z.string(),
  })
  .openapi('MaintenanceWindow');

const WindowParams = OrgIdParam.extend({
  windowId: z
    .string()
    .uuid()
    .openapi({ param: { name: 'windowId', in: 'path' } }),
});

function selectWindows(tx: Tx, orgId: string, id?: string) {
  return tx<MaintenanceWindow[]>`
    select w.id, w.title, w.description, ${tx.unsafe(iso('w.starts_at'))} as starts_at,
           ${tx.unsafe(iso('w.ends_at'))} as ends_at, w.public,
           coalesce((select array_agg(mm.monitor_id) from public.maintenance_monitors mm where mm.window_id = w.id), '{}') as monitor_ids,
           now() >= w.starts_at and now() < w.ends_at as active,
           ${tx.unsafe(iso('w.created_at'))} as created_at
    from public.maintenance_windows w
    where w.org_id = ${orgId} ${id ? tx`and w.id = ${id}` : tx`and w.ends_at > now() - interval '30 days'`}
    order by w.starts_at desc limit 100`;
}

export function maintenanceRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/maintenance',
      tags: ['Maintenance'],
      summary: 'Maintenance windows (upcoming, active and the last 30 days)',
      security,
      request: { params: OrgIdParam },
      responses: {
        200: {
          description: 'Windows',
          content: { 'application/json': { schema: z.object({ data: z.array(WindowSchema) }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const rows = await c
        .get('db')
        .asUser(c.get('user'), (tx) => selectWindows(tx, c.get('orgId')));
      return c.json({ data: [...rows] }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/maintenance',
      tags: ['Maintenance'],
      summary:
        'Schedule maintenance (member). Covered monitors open no incidents and send no alerts.',
      security,
      request: {
        params: OrgIdParam,
        body: {
          required: true,
          content: { 'application/json': { schema: createMaintenanceSchema } },
        },
      },
      responses: {
        201: { description: 'Created', content: { 'application/json': { schema: WindowSchema } } },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'member');
      const spec = c.req.valid('json');
      const orgId = c.get('orgId');
      const w = await c.get('db').asUser(c.get('user'), async (tx) => {
        const [row] = await tx<{ id: string }[]>`
          select app.create_maintenance(${orgId}, ${tx.json(spec)}) as id`;
        const [x] = await selectWindows(tx, orgId, row!.id);
        return x!;
      });
      publicCache.clear();
      return c.json(w, 201);
    },
  );

  r.openapi(
    createRoute({
      method: 'patch',
      path: '/orgs/{orgId}/maintenance/{windowId}',
      tags: ['Maintenance'],
      summary: 'Change a maintenance window (member)',
      security,
      request: {
        params: WindowParams,
        body: {
          required: true,
          content: { 'application/json': { schema: updateMaintenanceSchema } },
        },
      },
      responses: {
        200: { description: 'Updated', content: { 'application/json': { schema: WindowSchema } } },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'member');
      const { windowId } = c.req.valid('param');
      const spec = c.req.valid('json');
      const orgId = c.get('orgId');
      const w = await c.get('db').asUser(c.get('user'), async (tx) => {
        await tx`select app.update_maintenance(${orgId}, ${windowId}, ${tx.json(spec)})`;
        const [x] = await selectWindows(tx, orgId, windowId);
        return x;
      });
      if (!w) throw new AppError('NOT_FOUND', 'Maintenance window not found.');
      publicCache.clear();
      return c.json(w, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'delete',
      path: '/orgs/{orgId}/maintenance/{windowId}',
      tags: ['Maintenance'],
      summary: 'Delete a maintenance window (member)',
      security,
      request: { params: WindowParams },
      responses: { 204: { description: 'Deleted' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'member');
      const { windowId } = c.req.valid('param');
      await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx`select app.delete_maintenance(${c.get('orgId')}, ${windowId})`,
        );
      publicCache.clear();
      return c.body(null, 204);
    },
  );

  return r;
}
