import { createRoute, z } from '@hono/zod-openapi';
import {
  verifyDnsTxt,
  verifyHttpFile,
  normalizeDomain,
  DNS_CHALLENGE_PREFIX,
  HTTP_CHALLENGE_PATH,
} from '@cloudpulse/core';
import { createDomainSchema, type Domain } from '@cloudpulse/shared';
import { newRouter } from '../app';
import type { Tx } from '../lib/db';
import { requireRole } from '../lib/guards';
import { AppError } from '../lib/problem';
import { commonErrors, OrgIdParam, problem, security } from './schemas';

const DomainSchema = z
  .object({
    id: z.string().uuid(),
    domain: z.string(),
    method: z.enum(['dns_txt', 'http_file']),
    status: z.enum(['pending', 'verified', 'failed']),
    token: z.string(),
    verified_at: z.string().nullable(),
    last_checked_at: z.string().nullable(),
    last_error: z.string().nullable(),
    created_at: z.string(),
    monitor_count: z.number().int(),
    instructions: z.object({
      record_name: z.string().optional(),
      file_url: z.string().optional(),
      value: z.string(),
    }),
  })
  .openapi('Domain');

const DomainParams = OrgIdParam.extend({
  domainId: z
    .string()
    .uuid()
    .openapi({ param: { name: 'domainId', in: 'path' } }),
});

const ts = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

function withInstructions(d: Domain) {
  return {
    ...d,
    instructions:
      d.method === 'dns_txt'
        ? { record_name: `${DNS_CHALLENGE_PREFIX}.${d.domain}`, value: d.token }
        : { file_url: `https://${d.domain}${HTTP_CHALLENGE_PATH}`, value: d.token },
  };
}

export function domainRoutes() {
  const r = newRouter();

  const select = (tx: Tx, orgId: string, id?: string) => tx<Domain[]>`
    select d.id, d.domain::text as domain, d.method, d.status, d.token,
           ${tx.unsafe(ts('d.verified_at'))} as verified_at,
           ${tx.unsafe(ts('d.last_checked_at'))} as last_checked_at,
           d.last_error, ${tx.unsafe(ts('d.created_at'))} as created_at,
           (select count(*)::int from public.monitors m where m.domain_id = d.id) as monitor_count
    from public.verified_domains d
    where d.org_id = ${orgId} ${id ? tx`and d.id = ${id}` : tx``}
    order by d.domain`;

  r.openapi(
    createRoute({
      method: 'get',
      path: '/orgs/{orgId}/domains',
      tags: ['Domains'],
      summary: 'List domains and their verification state',
      security,
      request: { params: OrgIdParam },
      responses: {
        200: {
          description: 'Domains',
          content: { 'application/json': { schema: z.object({ data: z.array(DomainSchema) }) } },
        },
        ...commonErrors,
      },
    }),
    async (c) => {
      const rows = await c.get('db').asUser(c.get('user'), (tx) => select(tx, c.get('orgId')));
      return c.json({ data: rows.map(withInstructions) }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/domains',
      tags: ['Domains'],
      summary: 'Add a domain to verify (admin)',
      description:
        'Monitors can only target domains the organization has proven it controls, either with a DNS TXT record (covers subdomains) or a file served over HTTPS (covers one host).',
      security,
      request: {
        params: OrgIdParam,
        body: { content: { 'application/json': { schema: createDomainSchema } }, required: true },
      },
      responses: {
        201: { description: 'Created', content: { 'application/json': { schema: DomainSchema } } },
        409: problem('Domain already added or limit reached'),
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const body = c.req.valid('json');
      const domain = normalizeDomain(body.domain);
      if (!domain)
        throw new AppError(
          'URL_POLICY',
          'This domain is reserved, internal or not a public DNS name.',
        );
      const row = await c.get('db').asUser(c.get('user'), async (tx) => {
        const [created] = await tx<{ id: string }[]>`
          select id from app.create_domain(${c.get('orgId')}, ${domain}, ${body.method})`;
        const [d] = await select(tx, c.get('orgId'), created!.id);
        return d!;
      });
      return c.json(withInstructions(row), 201);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/orgs/{orgId}/domains/{domainId}/verify',
      tags: ['Domains'],
      summary: 'Check the DNS record or file now (admin)',
      security,
      request: { params: DomainParams },
      responses: {
        200: { description: 'Result', content: { 'application/json': { schema: DomainSchema } } },
        ...commonErrors,
      },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { domainId } = c.req.valid('param');
      const db = c.get('db');
      const [d] = await db.asUser(c.get('user'), (tx) => select(tx, c.get('orgId'), domainId));
      if (!d) throw new AppError('NOT_FOUND', 'Domain not found.');
      const outcome =
        d.method === 'dns_txt'
          ? await verifyDnsTxt(d.domain, d.token, c.get('outbound'))
          : await verifyHttpFile(d.domain, d.token, c.get('outbound'));
      const updated = await db.asUser(c.get('user'), async (tx) => {
        await tx`select app.record_domain_check(${c.get('orgId')}, ${domainId}, ${outcome.ok}, ${outcome.error ?? null})`;
        const [row] = await select(tx, c.get('orgId'), domainId);
        return row!;
      });
      return c.json(withInstructions(updated), 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'delete',
      path: '/orgs/{orgId}/domains/{domainId}',
      tags: ['Domains'],
      summary: 'Remove a domain (admin; only when no monitor uses it)',
      security,
      request: { params: DomainParams },
      responses: { 204: { description: 'Deleted' }, 409: problem('In use'), ...commonErrors },
    }),
    async (c) => {
      requireRole(c, 'admin');
      const { domainId } = c.req.valid('param');
      await c
        .get('db')
        .asUser(
          c.get('user'),
          (tx) => tx`select app.delete_domain(${c.get('orgId')}, ${domainId})`,
        );
      return c.body(null, 204);
    },
  );

  return r;
}
