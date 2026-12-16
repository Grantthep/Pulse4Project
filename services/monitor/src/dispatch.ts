import {
  ErrorCategory,
  evaluateHeartbeat,
  runHttpCheck,
  type CheckOutcome,
} from '@cloudpulse/core';
import type { ClaimedCheck, CompletedCheck, RunRecord, WorkerDb } from './db';

export interface DispatchOptions {
  shard: number;
  maxChecks: number;
  concurrency: number;
  runner: string;
  cron: string;
  colo?: string;
  fetch: typeof fetch;
  now?: () => number;
  log?: (event: string, data: Record<string, unknown>) => void;
}

/** Runs async tasks with at most `limit` in flight (Workers allow 6 open connections). */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function runOne(
  c: ClaimedCheck,
  opts: DispatchOptions,
  count: () => void,
): Promise<CheckOutcome> {
  const now = opts.now ?? Date.now;
  if (c.type === 'heartbeat') return evaluateHeartbeat(c.last_heartbeat_at, c.interval_s, now());
  if (!c.domain_verified || !c.url || !c.domain || !c.domain_method) {
    return {
      ok: false,
      degraded: false,
      status_code: null,
      response_ms: null,
      error_category: ErrorCategory.domain_unverified,
      checked_at: new Date(now()).toISOString(),
    };
  }
  const counted: typeof fetch = (input, init) => {
    count();
    return opts.fetch(input, init);
  };
  return runHttpCheck(
    {
      url: c.url,
      method: c.method,
      expectedStatusMin: c.expected_status_min,
      expectedStatusMax: c.expected_status_max,
      keyword: c.keyword,
      keywordMode: c.keyword_mode,
      timeoutMs: c.timeout_ms,
      latencyThresholdMs: c.latency_threshold_ms,
      grant: { domain: c.domain, method: c.domain_method },
    },
    { fetch: counted, now },
  );
}

/** One cron tick: claim due checks, run them, record results and a run summary. */
export async function dispatch(db: WorkerDb, opts: DispatchOptions): Promise<RunRecord> {
  const now = opts.now ?? Date.now;
  const started = new Date(now()).toISOString();
  let subrequests = 0;
  let errors = 0;
  let claimed: ClaimedCheck[] = [];
  let completed = 0;
  const notes: Record<string, unknown> = {};

  try {
    claimed = await db.claim(opts.maxChecks, opts.shard, opts.runner);
    const results = await mapLimit(
      claimed,
      opts.concurrency,
      async (c): Promise<CompletedCheck> => {
        let outcome: CheckOutcome;
        try {
          outcome = await runOne(c, opts, () => subrequests++);
        } catch (err) {
          errors++;
          opts.log?.('check_internal_error', { monitor_id: c.monitor_id, error: String(err) });
          outcome = {
            ok: false,
            degraded: false,
            status_code: null,
            response_ms: null,
            error_category: ErrorCategory.internal,
            checked_at: new Date(now()).toISOString(),
          };
        }
        return {
          ...outcome,
          monitor_id: c.monitor_id,
          lease_token: c.lease_token,
          ...(opts.colo ? { colo: opts.colo } : {}),
        };
      },
    );
    completed = await db.complete(results);
    if (completed < results.length) notes.fenced = results.length - completed;
  } catch (err) {
    errors++;
    notes.error = String(err).slice(0, 300);
    opts.log?.('dispatch_failed', { error: notes.error });
  }

  const run: RunRecord = {
    worker: opts.runner,
    cron: opts.cron,
    shard: opts.shard,
    started_at: started,
    finished_at: new Date(now()).toISOString(),
    claimed: claimed.length,
    completed,
    subrequests,
    errors,
    notes,
  };
  try {
    await db.recordRun(run);
  } catch (err) {
    opts.log?.('record_run_failed', { error: String(err) });
  }
  opts.log?.('dispatch_done', { ...run });
  return run;
}
