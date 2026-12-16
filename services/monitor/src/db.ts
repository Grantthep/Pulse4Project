import postgres from 'postgres';
import type { CheckOutcome } from '@cloudpulse/core';

export interface ClaimedCheck {
  monitor_id: string;
  lease_token: string;
  scheduled_for: string;
  type: 'http' | 'keyword' | 'heartbeat';
  url: string | null;
  host: string | null;
  method: 'GET' | 'HEAD';
  expected_status_min: number;
  expected_status_max: number;
  keyword: string | null;
  keyword_mode: 'present' | 'absent' | null;
  timeout_ms: number;
  latency_threshold_ms: number | null;
  interval_s: number;
  last_heartbeat_at: string | null;
  domain_verified: boolean;
  domain: string | null;
  domain_method: 'dns_txt' | 'http_file' | null;
}

export interface CompletedCheck extends CheckOutcome {
  monitor_id: string;
  lease_token: string;
  colo?: string;
}

export interface RunRecord {
  worker: string;
  cron: string;
  shard: number;
  started_at: string;
  finished_at: string;
  claimed: number;
  completed: number;
  subrequests: number;
  errors: number;
  notes?: Record<string, unknown>;
}

export interface ClaimedDelivery {
  id: string;
  channel_type: 'discord' | 'telegram';
  secret_ciphertext: string | null;
  telegram_chat_id: string | null;
  payload: Record<string, unknown> & {
    event: 'incident_opened' | 'incident_resolved' | 'test';
    org_id?: string;
  };
  attempts: number;
}

export interface DeliveryResult {
  id: string;
  ok: boolean;
  error?: string;
  retry_after_s?: number;
  disable_channel?: boolean;
}

export interface WorkerDb {
  claimDeliveries(limit: number): Promise<ClaimedDelivery[]>;
  completeDeliveries(results: DeliveryResult[]): Promise<number>;
  runMaintenance(): Promise<Record<string, unknown>>;
  /** Opens offline incidents for agents that stopped reporting. Returns how many. */
  checkAgentsOffline(): Promise<number>;
  claim(limit: number, shard: number, runner: string): Promise<ClaimedCheck[]>;
  complete(results: CompletedCheck[]): Promise<number>;
  recordRun(run: RunRecord): Promise<void>;
  close(): Promise<void>;
}

/** Connects as the cloudpulse_worker role, which may only execute worker.* functions. */
export function createWorkerDb(connectionString: string): WorkerDb {
  const sql = postgres(connectionString, {
    max: 1,
    idle_timeout: 5,
    connect_timeout: 5,
    fetch_types: false,
    prepare: true,
    onnotice: () => {},
  });
  return {
    async claim(limit, shard, runner) {
      const rows = await sql<ClaimedCheck[]>`
        select c.*, c.scheduled_for::text as scheduled_for, c.last_heartbeat_at::text as last_heartbeat_at
        from worker.claim_due_checks(${limit}, ${shard}, ${runner}) c`;
      return rows.map((r) => ({ ...r }));
    },
    async complete(results) {
      if (results.length === 0) return 0;
      const [row] = await sql<
        { n: number }[]
      >`select worker.complete_checks(${sql.json(results as never)}) as n`;
      return row?.n ?? 0;
    },
    async claimDeliveries(limit) {
      const rows = await sql<ClaimedDelivery[]>`
        select id::text as id, channel_type, secret_ciphertext, telegram_chat_id::text as telegram_chat_id, payload, attempts
        from worker.claim_deliveries(${limit})`;
      return rows.map((r) => ({ ...r }));
    },
    async completeDeliveries(results) {
      if (results.length === 0) return 0;
      const [row] = await sql<
        { n: number }[]
      >`select worker.complete_deliveries(${sql.json(results as never)}) as n`;
      return row?.n ?? 0;
    },
    async runMaintenance() {
      const [row] = await sql<
        { r: Record<string, unknown> }[]
      >`select worker.run_maintenance() as r`;
      const [agents] = await sql<
        { r: Record<string, unknown> }[]
      >`select worker.run_agent_maintenance() as r`;
      // Daily rollups read the hourly rollups written by run_maintenance, so this runs after it.
      const [reports] = await sql<
        { r: Record<string, unknown> }[]
      >`select worker.run_report_maintenance() as r`;
      return { ...(row?.r ?? {}), ...(agents?.r ?? {}), ...(reports?.r ?? {}) };
    },
    async checkAgentsOffline() {
      const [row] = await sql<{ n: number }[]>`select worker.check_agents_offline() as n`;
      return row?.n ?? 0;
    },
    async recordRun(run) {
      await sql`select worker.record_run(${sql.json(run as never)})`;
    },
    async close() {
      await sql.end({ timeout: 2 });
    },
  };
}
