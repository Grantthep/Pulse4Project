import { createRoute, z } from '@hono/zod-openapi';
import { paginationSchema, type AuditLogEntry } from '@cloudpulse/shared';
import { newRouter } from '../app';
import { decodeBigintCursor, encodeCursor, requireRole } from '../lib/guards';
import { commonErrors, OrgIdParam, security } from './schemas';

const AuditSchema = z
  .object({
    id: z.string(),
    action: z.string(),
    actor_user_id: z.string().nullable(),
    actor_email: z.string().nullable(),
    target_type: z.string().nullable(),
    target_id: z.string().nullable(),
    metadata: z.record(z.string(), z.unknown()),
    created_at: z.string(),
  })
  .openapi('AuditLogEntry');

const Query = paginationSchema.extend({
  action: z
    .string()
    .regex(/^[a-z_.]{1,64}$/)
    .optional(),
});

export function auditRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/audit-logs',
      tags: ['Audit'],
      summary: 'Audit log, newest first (admin)',
      security,
      request: { params: OrgIdParam, query: Query },
      responses: {
        200: {
          description: 'Page of audit entries',
          content: {
            'application/json': {
              schema: z.object({ data: z.array(AuditSchema), next_cursor: z.string().nullable() }),
            },
          },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { limit, cursor, action } = c.req.valid('query');
      const before = decodeBigintCursor(cursor);
      const rows = await c.get('db').asUser(
        c.get('user'),
        (tx) => tx<(AuditLogEntry & { actor_email: string | null })[]>`
          select a.id::text as id, a.action, a.actor_user_id, p.email::text as actor_email,
                 a.target_type, a.target_id, a.metadata,
                 to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at
          from public.audit_logs a
          left join public.profiles p on p.id = a.actor_user_id
          where a.org_id = ${c.get('orgId')}
            ${before ? tx`and a.id < ${before}` : tx``}
            ${action ? tx`and a.action = ${action}` : tx``}
          order by a.id desc
          limit ${limit + 1}`,
      );
      const page = rows.slice(0, limit);
      const next = rows.length > limit ? encodeCursor(page[page.length - 1]!.id) : null;
      return c.json({ data: page, next_cursor: next }, 200);
    },
  );

  return r;
}
