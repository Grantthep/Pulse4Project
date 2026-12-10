import { createRoute, z } from '@hono/zod-openapi';
import {
  acceptInvitationSchema,
  createInvitationSchema,
  type Invitation,
} from '@cloudpulse/shared';
import { newRouter } from '../app';
import { requireRole } from '../lib/guards';
import { commonErrors, OrgIdParam, problem, Role, security } from './schemas';

const InvitationSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string(),
    role: Role,
    expires_at: z.string(),
    created_at: z.string(),
  })
  .openapi('Invitation');

const CreatedInvitationSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string(),
    role: Role,
    expires_at: z.string(),
    token: z.string().openapi({ description: 'Shown once. Only its hash is stored.' }),
    accept_url: z.string(),
  })
  .openapi('CreatedInvitation');

export function invitationRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/invitations',
      tags: ['Invitations'],
      summary: 'Create a one-time invitation link (admin). No email is sent.',
      security,
      request: {
        params: OrgIdParam,
        body: {
          content: { 'application/json': { schema: createInvitationSchema } },
          required: true,
        },
      },
      responses: {
        201: {
          description: 'Created; the token is returned once',
          content: { 'application/json': { schema: CreatedInvitationSchema } },
        },
        409: problem('Already a member'),
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { email, role } = c.req.valid('json');
      const [row] = await c.get('db').asUser(
        c.get('user'),
        (tx) => tx<{ id: string; token: string; expires_at: string }[]>`
          select id, token, to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as expires_at
          from app.create_invitation(${c.get('orgId')}, ${email}, ${role})`,
      );
      const acceptUrl = `${c.env.APP_ORIGIN.replace(/\/$/, '')}/invite#${row!.token}`;
      return c.json(
        {
          id: row!.id,
          email,
          role,
          expires_at: row!.expires_at,
          token: row!.token,
          accept_url: acceptUrl,
        },
        201,
      );
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/invitations',
      tags: ['Invitations'],
      summary: 'List pending invitations (admin)',
      security,
      request: { params: OrgIdParam },
      responses: {
        200: {
          description: 'Pending invitations',
          content: {
            'application/json': { schema: z.object({ data: z.array(InvitationSchema) }) },
          },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const rows = await c.get('db').asUser(
        c.get('user'),
        (tx) => tx<Invitation[]>`
          select id, email::text as email, role,
                 to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as expires_at,
                 to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at
          from public.invitations
          where org_id = ${c.get('orgId')} and accepted_at is null and revoked_at is null and expires_at > now()
          order by created_at desc`,
      );
      return c.json({ data: [...rows] }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'delete',
      path: '/orgs/{orgId}/invitations/{id}',
      tags: ['Invitations'],
      summary: 'Revoke an invitation (admin)',
      security,
      request: {
        params: z.object({
          orgId: z
            .string()
            .uuid()
            .openapi({ param: { name: 'orgId', in: 'path' } }),
          id: z
            .string()
            .uuid()
            .openapi({ param: { name: 'id', in: 'path' } }),
        }),
      },
      responses: { 204: { description: 'Revoked' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { id } = c.req.valid('param');
      await c
        .get('db')
        .asUser(c.get('user'), (tx) => tx`select app.revoke_invitation(${c.get('orgId')}, ${id})`);
      return c.body(null, 204);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/invitations/accept',
      tags: ['Invitations'],
      summary: 'Accept an invitation addressed to your email',
      security,
      request: {
        body: {
          content: { 'application/json': { schema: acceptInvitationSchema } },
          required: true,
        },
      },
      responses: {
        200: {
          description: 'Joined',
          content: { 'application/json': { schema: z.object({ org_id: z.string().uuid() }) } },
        },
        400: problem('Invalid, expired or someone else’s invitation'),
        ...commonErrors,
      },
    }),
    async (c) => {
      const { token } = c.req.valid('json');
      const [row] = await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx<{ org_id: string }[]>`select app.accept_invitation(${token}) as org_id`,
        );
      return c.json({ org_id: row!.org_id }, 200);
    },
  );

  return r;
}
