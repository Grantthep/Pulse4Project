import { createRoute, z } from '@hono/zod-openapi';
import { newRouter } from '../app';
import { problem } from './schemas';

export function systemRoutes() {
  const r = newRouter();

  r.openapi(
    createRoute({
      method: 'get',
      path: '/healthz',
      tags: ['System'],
      summary: 'Liveness',
      responses: {
        200: {
          description: 'Worker is running',
          content: { 'application/json': { schema: z.object({ status: z.literal('ok') }) } },
        },
      },
    }),
    (c) => c.json({ status: 'ok' as const }, 200),
  );

  let lastReady: { at: number; ok: boolean } | null = null;
  r.openapi(
    createRoute({
      method: 'get',
      path: '/readyz',
      tags: ['System'],
      summary: 'Readiness (database reachable); cached 30 s per isolate',
      responses: {
        200: {
          description: 'Ready',
          content: { 'application/json': { schema: z.object({ status: z.literal('ready') }) } },
        },
        503: problem('Database unreachable'),
      },
    }),
    async (c) => {
      const now = Date.now();
      if (!lastReady || now - lastReady.at > 30_000) {
        try {
          await c.get('db').ping();
          lastReady = { at: now, ok: true };
        } catch (e) {
          c.get('log').warn('readiness check failed', {
            error: e instanceof Error ? e.message : 'unknown',
          });
          lastReady = { at: now, ok: false };
        }
      }
      if (!lastReady.ok) {
        return c.json(
          {
            type: 'about:blank',
            title: 'Not ready',
            status: 503,
            code: 'INTERNAL',
            request_id: c.get('requestId'),
          },
          503,
          { 'Content-Type': 'application/problem+json' },
        );
      }
      return c.json({ status: 'ready' as const }, 200);
    },
  );

  return r;
}
