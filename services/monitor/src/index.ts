import { createWorkerDb } from './db';
import { dispatch } from './dispatch';
import type { Env } from './env';

function intVar(v: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function log(event: string, data: Record<string, unknown>) {
  console.log(JSON.stringify({ level: 'info', event, ...data }));
}

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const cs = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
    if (!cs) {
      log('dispatch_skipped', { reason: 'no database configured' });
      return;
    }
    const db = createWorkerDb(cs);
    try {
      await dispatch(db, {
        shard: intVar(env.SHARD, 0, 0, 3),
        // Stay well under the free plan's 50 subrequests per invocation.
        maxChecks: intVar(env.MAX_CHECKS, 14, 1, 15),
        concurrency: intVar(env.CONCURRENCY, 5, 1, 5),
        runner: `cron-${crypto.randomUUID().slice(0, 8)}`,
        cron: controller.cron,
        fetch: (input, init) => fetch(input, init),
        log,
      });
    } finally {
      ctx.waitUntil(db.close());
    }
  },

  // No public HTTP surface: the monitor Worker only runs on its cron trigger.
  async fetch(): Promise<Response> {
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
