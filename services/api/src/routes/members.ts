import { createRoute, z } from '@hono/zod-openapi';
import { canAssignRole, updateMemberSchema, type Member } from '@cloudpulse/shared';
import { newRouter } from '../app';
import { requireRole } from '../lib/guards';
import { AppError } from '../lib/problem';
import { commonErrors, problem, Role, security } from './schemas';

const MemberSchema = z
  .object({
    user_id: z.string().uuid(),
    email: z.string().nullable(),
    display_name: z.string().nullable(),
    role: Role,
    joined_at: z.string(),
  })
  .openapi('Member');

const MemberParams = z.object({
  orgId: z
    .string()
    .uuid()
    .openapi({ param: { name: 'orgId', in: 'path' } }),
  userId: z
    .string()
    .uuid()
    .openapi({ param: { name: 'userId', in: 'path' } }),
});

export function memberRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/members',
      tags: ['Members'],
      summary: 'List members',
      security,
      request: {
        params: z.object({
          orgId: z
            .string()
            .uuid()
            .openapi({ param: { name: 'orgId', in: 'path' } }),
        }),
      },
      responses: {
        200: {
          description: 'Members',
          content: { 'application/json': { schema: z.object({ data: z.array(MemberSchema) }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const rows = await c.get('db').asUser(
        c.get('user'),
        (tx) => tx<Member[]>`
          select m.user_id, p.email::text as email, p.display_name, m.role,
                 to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as joined_at
          from public.organization_members m
          left join public.profiles p on p.id = m.user_id
          where m.org_id = ${c.get('orgId')}
          order by m.role desc, p.email`,
      );
      return c.json({ data: [...rows] }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'patch',
      path: '/orgs/{orgId}/members/{userId}',
      tags: ['Members'],
      summary: 'Change a member role (admin; owner role only by owners)',
      security,
      request: {
        params: MemberParams,
        body: { content: { 'application/json': { schema: updateMemberSchema } }, required: true },
      },
      responses: { 204: { description: 'Updated' }, 409: problem('Last owner'), ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { userId } = c.req.valid('param');
      const { role } = c.req.valid('json');
      if (!canAssignRole(c.get('orgRole'), role))
        throw new AppError('FORBIDDEN', 'Only owners can grant the owner role.');
      await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx`select app.set_member_role(${c.get('orgId')}, ${userId}, ${role})`,
        );
      return c.body(null, 204);
    },
  );

  r.openapi(
    createRoute({
      method: 'delete',
      path: '/orgs/{orgId}/members/{userId}',
      tags: ['Members'],
      summary: 'Remove a member (admin) or leave (yourself)',
      security,
      request: { params: MemberParams },
      responses: { 204: { description: 'Removed' }, 409: problem('Last owner'), ...commonErrors },
    }),
    async (c) => {
      const { userId } = c.req.valid('param');
      if (userId !== c.get('user').sub) requireRole(c, 'admin');
      await c
        .get('db')
        .asUser(c.get('user'), (tx) => tx`select app.remove_member(${c.get('orgId')}, ${userId})`);
      return c.body(null, 204);
    },
  );

  return r;
}
