import { createRoute, z } from '@hono/zod-openapi';
import type { Usage } from '@cloudpulse/shared';
import { newRouter } from '../app';
import { commonErrors, OrgIdParam, security } from './schemas';

const UsageSchema = z
  .object({
    plan_id: z.string(),
    period_start: z.string(),
    items: z.array(z.object({ key: z.string(), used: z.number(), limit: z.number() })),
    activity: z.object({
      checks_this_month: z.number(),
      notifications_sent_this_month: z.number(),
      agent_samples_today: z.number(),
    }),
  })
  .openapi('Usage');

const PlanSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    assignable: z.boolean(),
    limits: z.record(z.string(), z.number()),
    features: z.record(z.string(), z.boolean()),
  })
  .openapi('Plan');

export function usageRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/usage',
      tags: ['Usage and plans'],
      summary: 'Usage against plan limits',
      security,
      request: { params: OrgIdParam },
      responses: {
        200: { description: 'Usage', content: { 'application/json': { schema: UsageSchema } } },
        ...commonErrors,
      },
    }),
    async (c) => {
      const [row] = await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx<{ u: Usage }[]>`select app.get_usage(${c.get('orgId')}) as u`,
        );
      return c.json(row!.u, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/plans',
      tags: ['Usage and plans'],
      summary: 'Plan definitions (no auth). Only Beta can be assigned; there are no payments.',
      responses: {
        200: {
          description: 'Plans',
          content: { 'application/json': { schema: z.object({ data: z.array(PlanSchema) }) } },
        },
      },
    }),
    async (c) => {
      const rows = await c.get('db').asAnon(
        (tx) => tx<z.infer<typeof PlanSchema>[]>`
          select id, name, assignable, limits, features from public.plans order by assignable desc, id`,
      );
      c.header('Cache-Control', 'public, max-age=300');
      return c.json({ data: [...rows] }, 200);
    },
  );

  return r;
}
