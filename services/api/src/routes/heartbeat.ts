import { createRoute, z } from '@hono/zod-openapi';
import type { AppDeps } from '../app';
import { newRouter } from '../app';
import { AppError } from '../lib/problem';
import { problem } from './schemas';

const TOKEN = /^cph_[A-Za-z0-9_-]{43}$/;

/**
 * Public heartbeat ping: `curl -fsS https://<api>/heartbeat/<token>` at the end of a cron job.
 * Unauthenticated (the token is the secret), rate limited per client IP, and counted at most once
 * per 4 minutes per monitor by the database.
 */
export function heartbeatRoutes(deps: AppDeps) {
  const r = newRouter();
  for (const method of ['get', 'post'] as const) {
    r.openapi(
      createRoute({
        method,
        path: '/heartbeat/{token}',
        tags: ['Heartbeats'],
        summary: 'Record a heartbeat ping (no auth; the token is the secret)',
        request: {
          params: z.object({
            token: z.string().openapi({ param: { name: 'token', in: 'path' }, example: 'cph_…' }),
          }),
        },
        responses: {
          200: { description: 'Recorded', content: { 'text/plain': { schema: z.string() } } },
          404: problem('Unknown or paused heartbeat'),
          429: problem('Rate limited'),
        },
      }),
      async (c) => {
        c.header('Cache-Control', 'no-store');
        const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
        if (!(await deps.getRateLimiter(c.env).allow('write', `hb:${ip}`))) {
          c.header('Retry-After', '60');
          throw new AppError('RATE_LIMITED', 'Too many heartbeat pings from this address.');
        }
        const { token } = c.req.valid('param');
        if (!TOKEN.test(token)) throw new AppError('NOT_FOUND', 'Unknown heartbeat token.');
        const [row] = await c
          .get('db')
          .asAnon(
            (tx) => tx<{ status: string }[]>`select app.record_heartbeat(${token}) as status`,
          );
        if (row?.status === 'not_found')
          throw new AppError('NOT_FOUND', 'Unknown or paused heartbeat.');
        // A ping inside the 4-minute window is accepted but not stored again.
        return c.text(row?.status === 'ok' ? 'ok\n' : 'ok (already received)\n', 200);
      },
    );
  }
  return r;
}
