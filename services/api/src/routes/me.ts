import { createRoute, z } from '@hono/zod-openapi';
import { updateMeSchema, type Me, type OrgSummary } from '@cloudpulse/shared';
import { newRouter } from '../app';
import type { Tx } from '../lib/db';
import { commonErrors, OrgSummarySchema, security } from './schemas';

const MeSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().nullable(),
    display_name: z.string().nullable(),
    time_zone: z.string(),
    organizations: z.array(OrgSummarySchema),
  })
  .openapi('Me');

async function loadMe(tx: Tx, userId: string): Promise<Me> {
  const [profile] = await tx<
    { id: string; email: string | null; display_name: string | null; time_zone: string }[]
  >`
    select id, email::text as email, display_name, time_zone from public.profiles where id = ${userId}`;
  const organizations = await tx<OrgSummary[]>`
    select o.id, o.name, o.slug::text as slug, m.role, s.plan_id
    from public.organization_members m
    join public.organizations o on o.id = m.org_id
    join public.subscriptions s on s.org_id = o.id
    where m.user_id = ${userId}
    order by o.name`;
  return {
    id: userId,
    email: profile?.email ?? null,
    display_name: profile?.display_name ?? null,
    time_zone: profile?.time_zone ?? 'UTC',
    organizations: [...organizations],
  };
}

export function meRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/me',
      tags: ['Account'],
      summary: 'Current user and memberships',
      security,
      responses: {
        200: { description: 'Profile', content: { 'application/json': { schema: MeSchema } } },
        ...commonErrors,
      },
    }),
    async (c) => {
      const user = c.get('user');
      return c.json(await c.get('db').asUser(user, (tx) => loadMe(tx, user.sub)), 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'patch',
      path: '/me',
      tags: ['Account'],
      summary: 'Update display name or time zone',
      security,
      request: {
        body: { content: { 'application/json': { schema: updateMeSchema } }, required: true },
      },
      responses: {
        200: {
          description: 'Updated profile',
          content: { 'application/json': { schema: MeSchema } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const user = c.get('user');
      const body = c.req.valid('json');
      const me = await c.get('db').asUser(user, async (tx) => {
        if (body.display_name !== undefined) {
          await tx`update public.profiles set display_name = ${body.display_name} where id = ${user.sub}`;
        }
        if (body.time_zone !== undefined) {
          await tx`update public.profiles set time_zone = ${body.time_zone} where id = ${user.sub}`;
        }
        return loadMe(tx, user.sub);
      });
      return c.json(me, 200);
    },
  );

  return r;
}
