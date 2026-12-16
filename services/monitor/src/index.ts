import { createWorkerDb } from './db';
import { dispatch } from './dispatch';
import { dispatchNotifications } from './notifications';
import type { Env } from './env';

function intVar(v: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function log(event: string, data: Record<string, unknown>) {
  console.log(JSON.stringify({ level: 'info', event, ...data }));
}

/** Hourly: rollups, retention, degraded-mode check, quota snapshot. */
const MAINTENANCE_CRON = '7 * * * *';

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const cs = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
    if (!cs) {
      log('dispatch_skipped', { reason: 'no database configured' });
      return;
    }
    const db = createWorkerDb(cs);
    try {
      if (controller.cron === MAINTENANCE_CRON) {
        const out = await db.runMaintenance();
        log('maintenance_done', out);
        return;
      }
      const run = await dispatch(db, {
        shard: intVar(env.SHARD, 0, 0, 3),
        // Budget per invocation (Free: 50 subrequests): 12 checks x up to 3 fetches + 4 notifications + DB.
        maxChecks: intVar(env.MAX_CHECKS, 12, 1, 12),
        concurrency: intVar(env.CONCURRENCY, 5, 1, 5),
        runner: `cron-${crypto.randomUUID().slice(0, 8)}`,
        cron: controller.cron,
        fetch: (input, init) => fetch(input, init),
        log,
      });
      // Only shard 0 sends notifications, so a second shard never doubles the subrequest load.
      if (intVar(env.SHARD, 0, 0, 3) === 0) {
        // Agent offline detection is one DB call; its alerts go out in the same tick.
        const offline = await db.checkAgentsOffline();
        if (offline > 0) log('agents_offline', { count: offline });
        const n = await dispatchNotifications(db, {
          limit: intVar(env.NOTIFY_PER_RUN, 4, 0, 4),
          appOrigin: env.APP_ORIGIN ?? 'http://localhost:5173',
          channelSecretKey: env.CHANNEL_SECRET_KEY,
          telegramBotToken: env.TELEGRAM_BOT_TOKEN,
          fetch: (input, init) => fetch(input, init),
          log,
        });
        if (n.sent + n.failed > 0) log('notifications_done', { ...n, run: run.worker });
      }
    } catch (err) {
      log('scheduled_failed', { error: String(err).slice(0, 300) });
    } finally {
      ctx.waitUntil(db.close());
    }
  },

  // No public HTTP surface: the monitor Worker only runs on its cron trigger.
  async fetch(): Promise<Response> {
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
