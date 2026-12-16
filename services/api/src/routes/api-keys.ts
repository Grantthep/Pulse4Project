import { createRoute, z } from '@hono/zod-openapi';
import { createApiKeySchema, type ApiKey } from '@cloudpulse/shared';
import { newRouter } from '../app';
import type { Tx } from '../lib/db';
import { requireRole } from '../lib/guards';
import { commonErrors, OrgIdParam, problem, security } from './schemas';

const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const ApiKeySchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    token_prefix: z.string(),
    scopes: z.array(z.string()),
    expires_at: z.string().nullable(),
    revoked_at: z.string().nullable(),
    last_used_at: z.string().nullable(),
    created_by_email: z.string().nullable(),
    created_at: z.string(),
  })
  .openapi('ApiKey');

const KeyParams = OrgIdParam.extend({
  keyId: z
    .string()
    .uuid()
    .openapi({ param: { name: 'keyId', in: 'path' } }),
});

function selectKeys(tx: Tx, orgId: string, id?: string) {
  return tx<ApiKey[]>`
    select k.id, k.name, k.token_prefix, k.scopes, ${tx.unsafe(iso('k.expires_at'))} as expires_at,
           ${tx.unsafe(iso('k.revoked_at'))} as revoked_at, ${tx.unsafe(iso('k.last_used_at'))} as last_used_at,
           (select p.email::text from public.profiles p where p.id = k.created_by) as created_by_email,
           ${tx.unsafe(iso('k.created_at'))} as created_at
    from public.api_keys k where k.org_id = ${orgId} ${id ? tx`and k.id = ${id}` : tx``}
    order by k.revoked_at nulls first, k.created_at desc`;
}

/**
 * Org API keys. A key acts as the admin who created it, inside this org only, capped at
 * viewer (read) or member (write), and stops working if that admin leaves the org.
 */
export function apiKeyRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/api-keys',
      tags: ['API keys'],
      summary: 'List API keys (admin). Secrets are never returned.',
      security,
      request: { params: OrgIdParam },
      responses: {
        200: {
          description: 'Keys',
          content: { 'application/json': { schema: z.object({ data: z.array(ApiKeySchema) }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const rows = await c.get('db').asUser(c.get('user'), (tx) => selectKeys(tx, c.get('orgId')));
      return c.json({ data: [...rows] }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/api-keys',
      tags: ['API keys'],
      summary: 'Create an API key (admin). The key is returned once.',
      security,
      request: {
        params: OrgIdParam,
        body: { required: true, content: { 'application/json': { schema: createApiKeySchema } } },
      },
      responses: {
        201: {
          description: 'Created',
          content: {
            'application/json': { schema: z.object({ api_key: ApiKeySchema, token: z.string() }) },
          },
        },
        409: problem('Key limit reached'),
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const b = c.req.valid('json');
      const orgId = c.get('orgId');
      const expires = b.expires_in_days
        ? new Date(Date.now() + b.expires_in_days * 86_400_000).toISOString()
        : null;
      const out = await c.get('db').asUser(c.get('user'), async (tx) => {
        const [row] = await tx<{ id: string; token: string }[]>`
          select * from app.create_api_key(${orgId}, ${b.name}, ${[...new Set(b.scopes)]}::text[], ${expires})`;
        const [k] = await selectKeys(tx, orgId, row!.id);
        return { api_key: k!, token: row!.token };
      });
      return c.json(out, 201);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/api-keys/{keyId}/revoke',
      tags: ['API keys'],
      summary: 'Revoke an API key (admin). Takes effect on the next request.',
      security,
      request: { params: KeyParams },
      responses: { 204: { description: 'Revoked' }, ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { keyId } = c.req.valid('param');
      await c
        .get('db')
        .asUser(c.get('user'), (tx) => tx`select app.revoke_api_key(${c.get('orgId')}, ${keyId})`);
      return c.body(null, 204);
    },
  );

  return r;
}
