import { z } from 'zod';

/** Agent token: `cpa_<8 lowercase hex/alnum prefix>_<43 char base64url secret>`. Shown once at creation. */
export const AGENT_TOKEN_RE = /^cpa_([a-z0-9]{8})_([A-Za-z0-9_-]{43})$/;

export const AGENT_LIMITS = {
  maxSamplesPerBatch: 30,
  maxBodyBytes: 64 * 1024,
  uploadIntervalS: 300,
  sampleIntervalS: 60,
} as const;

export const AGENT_RULES = ['cpu_high', 'mem_high', 'disk_high', 'offline'] as const;
export type AgentRule = (typeof AGENT_RULES)[number];

const pct = z.number().min(0).max(100);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const agentSampleSchema = z.object({
  ts: z.string().datetime({ offset: true }),
  cpu_pct: pct.nullable().optional(),
  mem_pct: pct.nullable().optional(),
  mem_used_bytes: count.nullable().optional(),
  disk_pct: pct.nullable().optional(),
  net_rx_bps: count.nullable().optional(),
  net_tx_bps: count.nullable().optional(),
  uptime_s: count.nullable().optional(),
});
export type AgentSample = z.infer<typeof agentSampleSchema>;

export const agentBatchSchema = z.object({
  agent: z
    .object({
      version: z.string().max(32).optional(),
      hostname: z.string().max(255).optional(),
      os: z.string().max(32).optional(),
      platform: z.string().max(128).optional(),
      arch: z.string().max(32).optional(),
      health: z
        .object({
          buffered: z.number().int().min(0).max(100_000),
          dropped: z.number().int().min(0).max(1_000_000_000),
          last_error: z.string().max(200).nullable().optional(),
        })
        .optional(),
    })
    .default({}),
  samples: z.array(agentSampleSchema).max(AGENT_LIMITS.maxSamplesPerBatch),
});
export type AgentBatch = z.infer<typeof agentBatchSchema>;

const threshold = z.number().int().min(10).max(100).nullable();
export const createAgentSchema = z.object({ name: z.string().trim().min(1).max(80) });
export const updateAgentSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    cpu_alert_pct: threshold,
    mem_alert_pct: threshold,
    disk_alert_pct: threshold,
    offline_after_s: z.number().int().min(600).max(86_400).nullable(),
  })
  .partial();
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;

export interface Agent {
  id: string;
  name: string;
  token_prefix: string;
  status: 'online' | 'offline' | 'never_seen' | 'revoked';
  revoked_at: string | null;
  last_seen_at: string | null;
  version: string | null;
  hostname: string | null;
  os: string | null;
  platform: string | null;
  arch: string | null;
  health: { buffered: number; dropped: number; last_error: string | null } | null;
  last_sample: AgentSample | null;
  cpu_alert_pct: number | null;
  mem_alert_pct: number | null;
  disk_alert_pct: number | null;
  offline_after_s: number | null;
  open_incidents: number;
  created_at: string;
}

export interface AgentMetricPoint {
  t: string;
  cpu_avg: number | null;
  cpu_max: number | null;
  mem_avg: number | null;
  disk_max: number | null;
  net_rx_avg: number | null;
  net_tx_avg: number | null;
}

export const AGENT_RULE_TEXT: Record<AgentRule, string> = {
  cpu_high: 'High CPU',
  mem_high: 'High memory',
  disk_high: 'Disk almost full',
  offline: 'Offline',
};
