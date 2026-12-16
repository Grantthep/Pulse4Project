import { z } from '@hono/zod-openapi';
import { ROLES } from '@cloudpulse/shared';

/** OpenAPI-facing schemas shared by the route modules. */
export const Role = z.enum(ROLES).openapi('Role');

export const ProblemSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    code: z.string(),
    detail: z.string().optional(),
    request_id: z.string().optional(),
    errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  })
  .openapi('Problem');

export const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: ProblemSchema } },
});

export const commonErrors = {
  401: problem('Missing or invalid access token'),
  403: problem('Insufficient role'),
  404: problem('Not found'),
  422: problem('Validation error'),
  429: problem('Rate limited'),
};

export const OrgIdParam = z.object({
  orgId: z
    .string()
    .uuid()
    .openapi({ param: { name: 'orgId', in: 'path' } }),
});

export const OrgSummarySchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    role: Role,
    plan_id: z.string(),
  })
  .openapi('OrgSummary');

export const security = [{ bearer: [] }];
