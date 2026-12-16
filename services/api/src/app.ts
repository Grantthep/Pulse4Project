import { OpenAPIHono } from '@hono/zod-openapi';
import { cors } from 'hono/cors';
import { createMiddleware } from 'hono/factory';
import { secureHeaders } from 'hono/secure-headers';
import type { Env } from './env';
import type { Claims, Db } from './lib/db';
import type { TokenVerifier } from './lib/auth';
import type { RateLimiter } from './lib/ratelimit';
import { createLogger, type Logger } from './lib/logger';
import { AppError, fromDbError, toProblem } from './lib/problem';
import { hasRole, type Role } from '@cloudpulse/shared';
import { systemRoutes } from './routes/system';
import { meRoutes } from './routes/me';
import { orgRoutes } from './routes/orgs';
import { memberRoutes } from './routes/members';
import { invitationRoutes } from './routes/invitations';
import { auditRoutes } from './routes/audit';
import { domainRoutes } from './routes/domains';
import { monitorRoutes } from './routes/monitors';
import { dashboardRoutes } from './routes/dashboard';
import { heartbeatRoutes } from './routes/heartbeat';
import { incidentRoutes } from './routes/incidents';
import { channelRoutes } from './routes/channels';
import { telegramRoutes } from './routes/telegram';
import { agentIngestRoutes, agentRoutes } from './routes/agents';
import { publicStatusRoutes, statusPageRoutes } from './routes/status-pages';
import { maintenanceRoutes } from './routes/maintenance';
import { apiKeyRoutes } from './routes/api-keys';
import { usageRoutes } from './routes/usage';
import { reportRoutes } from './routes/reports';

export interface AppDeps {
  /** Returns a Db for this request and a function to release it after the response. */
  getDb(env: Env): { db: Db; release: () => Promise<void> };
  getVerifier(env: Env): TokenVerifier;
  getRateLimiter(env: Env): RateLimiter;
  logSink?: (line: string) => void;
  /** Outbound fetch for domain verification (injectable for tests). */
  fetch?: typeof fetch;
}

export interface Vars {
  requestId: string;
  log: Logger;
  db: Db;
  user: Claims;
  orgId: string;
  orgRole: Role;
  outbound: typeof fetch;
  /** Set when the request authenticated with an org API key instead of a user session. */
  apiKey?: { orgId: string; scopes: string[] };
}

export type AppEnv = { Bindings: Env; Variables: Vars };
export type App = OpenAPIHono<AppEnv>;

export function newRouter(): App {
  return new OpenAPIHono<AppEnv>({
    defaultHook: (result) => {
      if (!result.success) {
        throw new AppError(
          'VALIDATION',
          'The request did not pass validation.',
          result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        );
      }
    },
  });
}

const DOCS_BASE = 'https://github.com/Grantthep/Pulse4Project/blob/main/docs/API.md#';

export function createApp(deps: AppDeps): App {
  const app = newRouter();

  // Request id, structured logging and per-request database handle.
  app.use('*', async (c, next) => {
    const incoming = c.req.header('x-request-id');
    const requestId =
      incoming && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    const log = createLogger(c.env.LOG_LEVEL, { request_id: requestId }, deps.logSink);
    c.set('requestId', requestId);
    c.set('log', log);
    c.set('outbound', deps.fetch ?? ((input, init) => fetch(input, init)));
    c.header('X-Request-Id', requestId);
    const started = Date.now();
    let release: (() => Promise<void>) | undefined;
    try {
      const handle = deps.getDb(c.env);
      release = handle.release;
      c.set('db', handle.db);
      await next();
    } finally {
      log.info('request', {
        method: c.req.method,
        path: new URL(c.req.url).pathname,
        status: c.res.status,
        duration_ms: Date.now() - started,
      });
      if (release) {
        const p = release();
        try {
          c.executionCtx.waitUntil(p);
        } catch {
          await p; // no execution context (tests)
        }
      }
    }
  });

  app.use('*', secureHeaders({ crossOriginResourcePolicy: 'same-site' }));
  app.use('/v1/*', async (c, next) => {
    const allowed = c.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim());
    return cors({
      origin: (origin) => (allowed.includes(origin) ? origin : null),
      allowHeaders: ['Authorization', 'Content-Type', 'X-Request-Id', 'Idempotency-Key'],
      allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      exposeHeaders: ['X-Request-Id', 'Retry-After'],
      maxAge: 600,
    })(c, next);
  });
  app.use('/v1/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  // Authentication for everything under /v1 except public endpoints. Two schemes:
  // `Bearer <Supabase access token>` and `ApiKey cpk_<prefix>_<secret>` (org API keys, Phase 5).
  app.use('/v1/*', async (c, next) => {
    if (c.req.method === 'OPTIONS' || isPublicPath(c.req.path)) return next();
    const header = c.req.header('authorization') ?? '';
    const key = /^ApiKey\s+cpk_([a-z0-9]{8})_([A-Za-z0-9_-]{43})$/.exec(header);
    if (key) {
      // Each attempt costs a database query, so API key authentication is limited per client IP
      // before the lookup (security review F-1). Normal per-key limits still apply afterwards.
      const ip = c.req.header('cf-connecting-ip') ?? 'anonymous';
      if (!(await deps.getRateLimiter(c.env).allow('read', `apikey:${ip}`))) {
        c.header('Retry-After', '60');
        throw new AppError('RATE_LIMITED', 'Slow down and try again in a minute.');
      }
      const [row] = await c.get('db').asAnon(
        (tx) => tx<{ org_id: string; user_id: string; email: string; scopes: string[] }[]>`
          select org_id, user_id, email, scopes from app.authenticate_api_key(${key[1]!}, ${key[2]!})`,
      );
      if (!row) throw new AppError('UNAUTHENTICATED', 'Invalid, expired or revoked API key.');
      const scoped = `/v1/orgs/${row.org_id}`;
      if (c.req.path !== scoped && !c.req.path.startsWith(`${scoped}/`)) {
        throw new AppError(
          'FORBIDDEN',
          "An API key only works on its own organization's endpoints.",
        );
      }
      if (c.req.method !== 'GET' && !row.scopes.includes('write')) {
        throw new AppError('FORBIDDEN', 'This API key is read-only.');
      }
      c.set('apiKey', { orgId: row.org_id, scopes: row.scopes });
      c.set('user', {
        sub: row.user_id,
        email: row.email,
        role: 'authenticated',
        // The database caps the role with this claim as well (private.require_role).
        cp_max_role: row.scopes.includes('write') ? 'member' : 'viewer',
      });
      return next();
    }
    const match = /^Bearer\s+([A-Za-z0-9._-]+)$/.exec(header);
    if (!match?.[1])
      throw new AppError(
        'UNAUTHENTICATED',
        'Send a Supabase access token as a Bearer token, or an org API key as "ApiKey cpk_…".',
      );
    c.set('user', await deps.getVerifier(c.env).verify(match[1]));
    await next();
  });

  // Rate limiting keyed by user (authenticated) or client IP.
  app.use('/v1/*', async (c, next) => {
    if (c.req.method === 'OPTIONS' || c.req.path === '/v1/openapi.json') return next();
    const key = c.get('user')?.sub ?? c.req.header('cf-connecting-ip') ?? 'anonymous';
    const sensitive =
      /\/(invitations(\/accept)?|verify|rotate-token|test|link-code)$/.test(c.req.path) &&
      c.req.method === 'POST';
    const cls = sensitive ? 'sensitive' : c.req.method === 'GET' ? 'read' : 'write';
    if (!(await deps.getRateLimiter(c.env).allow(cls, key))) {
      c.header('Retry-After', '60');
      throw new AppError('RATE_LIMITED', 'Slow down and try again in a minute.');
    }
    await next();
  });

  // Organization membership: resolves the caller's role (under RLS) for /v1/orgs/:orgId/*.
  app.use('/v1/orgs/:orgId/*', orgContext);
  app.use('/v1/orgs/:orgId', orgContext);

  app.route('/', systemRoutes());
  app.route('/', heartbeatRoutes(deps));
  app.route('/', telegramRoutes(deps));
  app.route('/', agentIngestRoutes(deps));
  app.route('/v1', meRoutes());
  app.route('/v1', orgRoutes());
  app.route('/v1', memberRoutes());
  app.route('/v1', invitationRoutes());
  app.route('/v1', auditRoutes());
  app.route('/v1', domainRoutes());
  app.route('/v1', monitorRoutes());
  app.route('/v1', dashboardRoutes());
  app.route('/v1', incidentRoutes());
  app.route('/v1', channelRoutes());
  app.route('/v1', agentRoutes());
  app.route('/v1', statusPageRoutes());
  app.route('/v1', maintenanceRoutes());
  app.route('/v1', apiKeyRoutes());
  app.route('/v1', usageRoutes());
  app.route('/v1', reportRoutes());
  app.route('/v1', publicStatusRoutes());

  app.doc31('/v1/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'CloudPulse API',
      version: '0.1.0',
      description: 'REST API for CloudPulse. Errors use RFC 9457 problem details.',
    },
  });
  app.openAPIRegistry.registerComponent('securitySchemes', 'bearer', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'Supabase access token (JWT)',
  });
  app.openAPIRegistry.registerComponent('securitySchemes', 'apiKey', {
    type: 'apiKey',
    in: 'header',
    name: 'Authorization',
    description: 'ApiKey cpk_<prefix>_<secret> (org API key, scopes read/write)',
  });
  app.openAPIRegistry.registerComponent('securitySchemes', 'agent', {
    type: 'apiKey',
    in: 'header',
    name: 'Authorization',
    description: 'Agent cpa_<prefix>_<secret>',
  });

  app.notFound((c) => {
    const err = new AppError('NOT_FOUND', 'No such route.');
    return c.json(toProblem(err, c.get('requestId'), DOCS_BASE), 404, {
      'Content-Type': 'application/problem+json',
    });
  });

  app.onError((e, c) => {
    const err = e instanceof AppError ? e : fromDbError(e);
    const requestId = c.get('requestId') ?? 'unknown';
    if (!err) {
      c.get('log')?.error('unhandled error', { error: e instanceof Error ? e.message : String(e) });
      const internal = new AppError('INTERNAL');
      return c.json(toProblem(internal, requestId, DOCS_BASE), 500, {
        'Content-Type': 'application/problem+json',
      });
    }
    if (err.status >= 500) c.get('log')?.error('request failed', { code: err.code });
    return c.json(toProblem(err, requestId, DOCS_BASE), err.status as 400, {
      'Content-Type': 'application/problem+json',
    });
  });

  return app;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Endpoints under /v1 that need no authentication. */
function isPublicPath(path: string): boolean {
  return path === '/v1/openapi.json' || path === '/v1/plans' || path.startsWith('/v1/public/');
}

const orgContext = createMiddleware<AppEnv>(async (c, next) => {
  const orgId = c.req.param('orgId');
  if (!orgId || !UUID.test(orgId)) throw new AppError('NOT_FOUND', 'Organization not found.');
  const user = c.get('user');
  const rows = await c.get('db').asUser(
    user,
    (tx) =>
      tx<{ role: Role }[]>`
        select role from public.organization_members where org_id = ${orgId} and user_id = ${user.sub}`,
  );
  if (!rows[0]) throw new AppError('NOT_FOUND', 'Organization not found.');
  c.set('orgId', orgId);
  // API keys never act above their scope: read → viewer, write → at most member. Admin-only
  // routes (keys, members, channels, status pages, agents) are therefore closed to API keys.
  const apiKey = c.get('apiKey');
  const role = rows[0].role;
  c.set(
    'orgRole',
    !apiKey
      ? role
      : apiKey.scopes.includes('write')
        ? hasRole(role, 'member')
          ? 'member'
          : role
        : 'viewer',
  );
  await next();
});
