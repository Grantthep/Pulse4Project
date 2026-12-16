import { createRoute, z } from '@hono/zod-openapi';
import {
  componentsSchema,
  createStatusPageSchema,
  updateStatusPageSchema,
  type PublicStatus,
  type StatusPage,
} from '@cloudpulse/shared';
import { newRouter } from '../app';
import type { Tx } from '../lib/db';
import { requireRole } from '../lib/guards';
import { AppError } from '../lib/problem';
import { commonErrors, OrgIdParam, problem, security } from './schemas';

const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const StatusPageSchema = z
  .object({
    id: z.string().uuid(),
    slug: z.string(),
    title: z.string(),
    description: z.string().nullable(),
    accent_color: z.string(),
    published: z.boolean(),
    show_uptime: z.boolean(),
    components: z.array(
      z.object({
        monitor_id: z.string().uuid(),
        display_name: z.string(),
        monitor_name: z.string(),
      }),
    ),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('StatusPage');

const PageParams = OrgIdParam.extend({
  pageId: z
    .string()
    .uuid()
    .openapi({ param: { name: 'pageId', in: 'path' } }),
});

function selectPages(tx: Tx, orgId: string, id?: string) {
  return tx<StatusPage[]>`
    select p.id, p.slug::text as slug, p.title, p.description, p.accent_color, p.published, p.show_uptime,
           coalesce((select jsonb_agg(jsonb_build_object('monitor_id', c.monitor_id, 'display_name', c.display_name,
                                                         'monitor_name', m.name) order by c.sort)
                     from public.status_page_components c join public.monitors m on m.id = c.monitor_id
                     where c.status_page_id = p.id), '[]'::jsonb) as components,
           ${tx.unsafe(iso('p.created_at'))} as created_at, ${tx.unsafe(iso('p.updated_at'))} as updated_at
    from public.status_pages p where p.org_id = ${orgId} ${id ? tx`and p.id = ${id}` : tx``}
    order by p.created_at`;
}

export function statusPageRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/status-pages',
      tags: ['Status pages'],
      summary: 'List status pages',
      security,
      request: { params: OrgIdParam },
      responses: {
        200: {
          description: 'Pages',
          content: {
            'application/json': { schema: z.object({ data: z.array(StatusPageSchema) }) },
          },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const rows = await c.get('db').asUser(c.get('user'), (tx) => selectPages(tx, c.get('orgId')));
      return c.json({ data: [...rows] }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/status-pages',
      tags: ['Status pages'],
      summary: 'Create a status page (admin). Unpublished until you publish it.',
      security,
      request: {
        params: OrgIdParam,
        body: {
          required: true,
          content: { 'application/json': { schema: createStatusPageSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created',
          content: { 'application/json': { schema: StatusPageSchema } },
        },
        409: problem('Limit reached or slug taken'),
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const spec = c.req.valid('json');
      const orgId = c.get('orgId');
      const page = await c.get('db').asUser(c.get('user'), async (tx) => {
        const [row] = await tx<{ id: string }[]>`
          select app.create_status_page(${orgId}, ${tx.json(spec)}) as id`;
        const [p] = await selectPages(tx, orgId, row!.id);
        return p!;
      });
      return c.json(page, 201);
    },
  );

  r.openapi(
    createRoute({
      method: 'patch',
      path: '/orgs/{orgId}/status-pages/{pageId}',
      tags: ['Status pages'],
      summary: 'Update or publish/unpublish a status page (admin)',
      security,
      request: {
        params: PageParams,
        body: {
          required: true,
          content: { 'application/json': { schema: updateStatusPageSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated',
          content: { 'application/json': { schema: StatusPageSchema } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { pageId } = c.req.valid('param');
      const spec = c.req.valid('json');
      const orgId = c.get('orgId');
      const page = await c.get('db').asUser(c.get('user'), async (tx) => {
        await tx`select app.update_status_page(${orgId}, ${pageId}, ${tx.json(spec)})`;
        const [p] = await selectPages(tx, orgId, pageId);
        return p!;
      });
      publicCache.clear();
      return c.json(page, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'put',
      path: '/orgs/{orgId}/status-pages/{pageId}/components',
      tags: ['Status pages'],
      summary: 'Replace the explicit list of monitors shown on the page (admin)',
      description: 'Only listed monitors appear, under the display name given here.',
      security,
      request: {
        params: PageParams,
        body: { required: true, content: { 'application/json': { schema: componentsSchema } } },
      },
      responses: {
        200: {
          description: 'Updated',
          content: { 'application/json': { schema: StatusPageSchema } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { pageId } = c.req.valid('param');
      const { components } = c.req.valid('json');
      const orgId = c.get('orgId');
      const page = await c.get('db').asUser(c.get('user'), async (tx) => {
        await tx`select app.set_status_page_components(${orgId}, ${pageId}, ${tx.json(components)})`;
        const [p] = await selectPages(tx, orgId, pageId);
        return p!;
      });
      publicCache.clear();
      return c.json(page, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'delete',
      path: '/orgs/{orgId}/status-pages/{pageId}',
      tags: ['Status pages'],
      summary: 'Delete a status page (admin)',
      security,
      request: { params: PageParams },
      responses: { 204: { description: 'Deleted' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { pageId } = c.req.valid('param');
      await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx`select app.delete_status_page(${c.get('orgId')}, ${pageId})`,
        );
      publicCache.clear();
      return c.body(null, 204);
    },
  );

  return r;
}

// ---------------------------------------------------------------------------
// Public status payload with a small in-isolate cache.
// Fresh for 30 s; if the database fails, a cached copy up to 10 minutes old is served and
// marked stale. Isolates are short-lived, so this is best effort (FREE_TIER_BUDGET.md §6).
// ---------------------------------------------------------------------------
export const PUBLIC_FRESH_MS = 30_000;
export const PUBLIC_STALE_MS = 600_000;
const MAX_ENTRIES = 200;
export const publicCache = new Map<string, { at: number; body: PublicStatus | null }>();

const SlugParam = z.object({
  slug: z
    .string()
    .min(3)
    .max(40)
    .regex(/^[A-Za-z0-9-]+$/)
    .openapi({ param: { name: 'slug', in: 'path' }, example: 'acme' }),
});

export function publicStatusRoutes(now: () => number = Date.now) {
  const r = newRouter();
  r.openapi(
    createRoute({
      method: 'get',
      path: '/public/status/{slug}',
      tags: ['Status pages'],
      summary: 'Public status page payload (no auth)',
      description:
        'Display names, states, daily uptime, public incident updates and upcoming public maintenance. No URLs, hosts, ids, timings or error text.',
      request: { params: SlugParam },
      responses: {
        200: { description: 'Status', content: { 'application/json': { schema: z.any() } } },
        404: problem('No published page with this address'),
        429: problem('Rate limited'),
        503: problem('Temporarily unavailable'),
      },
    }),
    async (c) => {
      const slug = c.req.valid('param').slug.toLowerCase();
      const t = now();
      const hit = publicCache.get(slug);
      let body: PublicStatus | null;
      let stale = false;
      if (hit && t - hit.at < PUBLIC_FRESH_MS) {
        body = hit.body;
      } else {
        try {
          const [row] = await c
            .get('db')
            .asAnon(
              (tx) => tx<{ s: PublicStatus | null }[]>`select app.get_public_status(${slug}) as s`,
            );
          body = row?.s ?? null;
          if (publicCache.size >= MAX_ENTRIES) publicCache.clear();
          publicCache.set(slug, { at: t, body });
        } catch (e) {
          if (!hit || t - hit.at > PUBLIC_STALE_MS) throw e;
          c.get('log').warn('public status served stale', { slug });
          body = hit.body;
          stale = true;
        }
      }
      if (!body) throw new AppError('NOT_FOUND', 'No published status page at this address.');
      c.header('Cache-Control', 'public, max-age=30');
      if (stale) c.header('X-Status-Stale', '1');
      return c.json(body, 200);
    },
  );
  return r;
}
