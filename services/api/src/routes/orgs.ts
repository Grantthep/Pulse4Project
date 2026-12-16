import { createRoute, z } from '@hono/zod-openapi';
import { createOrgSchema, deleteOrgSchema, updateOrgSchema } from '@cloudpulse/shared';
import { newRouter } from '../app';
import type { Tx } from '../lib/db';
import { requireRole } from '../lib/guards';
import { AppError } from '../lib/problem';
import { commonErrors, OrgIdParam, problem, Role, security } from './schemas';

const OrgSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    role: Role,
    plan: z.object({
      id: z.string(),
      name: z.string(),
      limits: z.record(z.string(), z.unknown()),
      features: z.record(z.string(), z.unknown()),
    }),
    member_count: z.number().int(),
    created_at: z.string(),
  })
  .openapi('Organization');

type OrgRow = z.infer<typeof OrgSchema>;

async function loadOrg(tx: Tx, orgId: string, userId: string): Promise<OrgRow> {
  const [row] = await tx<OrgRow[]>`
    select o.id, o.name, o.slug::text as slug, m.role,
           json_build_object('id', p.id, 'name', p.name, 'limits', p.limits, 'features', p.features) as plan,
           (select count(*)::int from public.organization_members x where x.org_id = o.id) as member_count,
           to_char(o.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at
    from public.organizations o
    join public.organization_members m on m.org_id = o.id and m.user_id = ${userId}
    join public.subscriptions s on s.org_id = o.id
    join public.plans p on p.id = s.plan_id
    where o.id = ${orgId}`;
  if (!row) throw new AppError('NOT_FOUND', 'Organization not found.');
  return row;
}

export function orgRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs',
      tags: ['Organizations'],
      summary: 'Create an organization (you become owner)',
      security,
      request: {
        body: { content: { 'application/json': { schema: createOrgSchema } }, required: true },
      },
      responses: {
        201: { description: 'Created', content: { 'application/json': { schema: OrgSchema } } },
        409: problem('Slug taken or organization limit reached'),
        ...commonErrors,
      },
    }),
    async (c) => {
      const user = c.get('user');
      const { name, slug } = c.req.valid('json');
      const org = await c.get('db').asUser(user, async (tx) => {
        const [created] = await tx<
          { id: string }[]
        >`select app.create_organization(${name}, ${slug}) as id`;
        return loadOrg(tx, created!.id, user.sub);
      });
      return c.json(org, 201);
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}',
      tags: ['Organizations'],
      summary: 'Organization details, plan and entitlements',
      security,
      request: { params: OrgIdParam },
      responses: {
        200: {
          description: 'Organization',
          content: { 'application/json': { schema: OrgSchema } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const user = c.get('user');
      return c.json(
        await c.get('db').asUser(user, (tx) => loadOrg(tx, c.get('orgId'), user.sub)),
        200,
      );
    },
  );

  r.openapi(
    createRoute({
      method: 'patch',
      path: '/orgs/{orgId}',
      tags: ['Organizations'],
      summary: 'Rename (admin)',
      security,
      request: {
        params: OrgIdParam,
        body: { content: { 'application/json': { schema: updateOrgSchema } }, required: true },
      },
      responses: {
        200: { description: 'Updated', content: { 'application/json': { schema: OrgSchema } } },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const user = c.get('user');
      const { name } = c.req.valid('json');
      const org = await c.get('db').asUser(user, async (tx) => {
        await tx`select app.update_organization(${c.get('orgId')}, ${name})`;
        return loadOrg(tx, c.get('orgId'), user.sub);
      });
      return c.json(org, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'delete',
      path: '/orgs/{orgId}',
      tags: ['Organizations'],
      summary: 'Delete the organization and all its data (owner; confirm with the slug)',
      security,
      request: {
        params: OrgIdParam,
        body: { content: { 'application/json': { schema: deleteOrgSchema } }, required: true },
      },
      responses: { 204: { description: 'Deleted' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'owner');
      const { confirm } = c.req.valid('json');
      await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx`select app.delete_organization(${c.get('orgId')}, ${confirm})`,
        );
      return c.body(null, 204);
    },
  );

  return r;
}
