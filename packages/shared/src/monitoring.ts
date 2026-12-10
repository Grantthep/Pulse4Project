import { z } from 'zod';

export const MONITOR_TYPES = ['http', 'keyword', 'heartbeat'] as const;
export type MonitorType = (typeof MONITOR_TYPES)[number];
export const MONITOR_STATES = ['pending', 'up', 'degraded', 'down', 'paused'] as const;
export type MonitorState = (typeof MONITOR_STATES)[number];
export const DOMAIN_METHODS = ['dns_txt', 'http_file'] as const;
export type DomainMethod = (typeof DOMAIN_METHODS)[number];
export const DOMAIN_STATUSES = ['pending', 'verified', 'failed'] as const;
export type DomainStatus = (typeof DOMAIN_STATUSES)[number];

/** Beta limits (docs/FREE_TIER_BUDGET.md). The database enforces them again. */
export const MONITOR_LIMITS = {
  minIntervalS: 300,
  maxIntervalS: 86_400,
  minTimeoutMs: 1000,
  maxTimeoutMs: 10_000,
  maxKeywordLength: 128,
} as const;

export const INTERVAL_CHOICES = [300, 600, 900, 1800, 3600] as const;

export const createDomainSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .min(4)
    .max(253)
    .regex(
      /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/,
      'Enter a domain like example.com',
    ),
  method: z.enum(DOMAIN_METHODS),
});
export type CreateDomainInput = z.infer<typeof createDomainSchema>;

const monitorCommon = {
  name: z.string().trim().min(1).max(80),
  interval_s: z
    .number()
    .int()
    .min(MONITOR_LIMITS.minIntervalS)
    .max(MONITOR_LIMITS.maxIntervalS)
    .default(300),
  failure_threshold: z.number().int().min(1).max(10).default(2),
  recovery_threshold: z.number().int().min(1).max(10).default(2),
};

const httpFields = {
  url: z.string().trim().min(1).max(2048),
  method: z.enum(['GET', 'HEAD']).default('GET'),
  expected_status_min: z.number().int().min(100).max(599).default(200),
  expected_status_max: z.number().int().min(100).max(599).default(399),
  timeout_ms: z
    .number()
    .int()
    .min(MONITOR_LIMITS.minTimeoutMs)
    .max(MONITOR_LIMITS.maxTimeoutMs)
    .default(10_000),
  latency_threshold_ms: z.number().int().min(100).max(60_000).nullable().optional(),
};

export const createMonitorSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('http'), ...monitorCommon, ...httpFields }),
    z.object({
      type: z.literal('keyword'),
      ...monitorCommon,
      ...httpFields,
      method: z.literal('GET').default('GET'),
      keyword: z.string().min(1).max(MONITOR_LIMITS.maxKeywordLength),
      keyword_mode: z.enum(['present', 'absent']).default('present'),
    }),
    z.object({ type: z.literal('heartbeat'), ...monitorCommon }),
  ])
  .refine((m) => m.type === 'heartbeat' || m.expected_status_min <= m.expected_status_max, {
    message: 'The lowest expected status must not be above the highest.',
    path: ['expected_status_max'],
  });
export type CreateMonitorInput = z.input<typeof createMonitorSchema>;

export const updateMonitorSchema = z
  .object({
    name: monitorCommon.name,
    interval_s: monitorCommon.interval_s.unwrap(),
    failure_threshold: monitorCommon.failure_threshold.unwrap(),
    recovery_threshold: monitorCommon.recovery_threshold.unwrap(),
    url: httpFields.url,
    method: z.enum(['GET', 'HEAD']),
    expected_status_min: httpFields.expected_status_min.unwrap(),
    expected_status_max: httpFields.expected_status_max.unwrap(),
    timeout_ms: httpFields.timeout_ms.unwrap(),
    latency_threshold_ms: z.number().int().min(100).max(60_000).nullable(),
    keyword: z.string().min(1).max(MONITOR_LIMITS.maxKeywordLength),
    keyword_mode: z.enum(['present', 'absent']),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Send at least one field.' });
export type UpdateMonitorInput = z.infer<typeof updateMonitorSchema>;

export interface Domain {
  id: string;
  domain: string;
  method: DomainMethod;
  status: DomainStatus;
  token: string;
  verified_at: string | null;
  last_checked_at: string | null;
  last_error: string | null;
  created_at: string;
  monitor_count: number;
}

export interface Monitor {
  id: string;
  name: string;
  type: MonitorType;
  url: string | null;
  host: string | null;
  method: 'GET' | 'HEAD';
  expected_status_min: number;
  expected_status_max: number;
  keyword: string | null;
  keyword_mode: 'present' | 'absent' | null;
  interval_s: number;
  timeout_ms: number;
  failure_threshold: number;
  recovery_threshold: number;
  latency_threshold_ms: number | null;
  paused: boolean;
  state: MonitorState;
  state_changed_at: string;
  needs_attention: boolean;
  last_checked_at: string | null;
  last_status_code: number | null;
  last_response_ms: number | null;
  last_error_category: number | null;
  last_heartbeat_at: string | null;
  next_run_at: string;
  created_at: string;
  uptime_24h: number | null;
}

export interface CheckResult {
  scheduled_for: string;
  checked_at: string;
  ok: boolean;
  degraded: boolean;
  status_code: number | null;
  response_ms: number | null;
  error_category: number;
}

export interface SeriesPoint {
  t: string;
  checks: number;
  failures: number;
  avg_ms: number | null;
  max_ms: number | null;
}

export interface MonitorStats {
  uptime_24h: number | null;
  uptime_7d: number | null;
  avg_ms_24h: number | null;
  p95_ms_24h: number | null;
  checks_24h: number;
}

export interface DashboardSummary {
  counts: Record<MonitorState, number>;
  total: number;
  uptime_24h: number | null;
  avg_ms_24h: number | null;
  recent_failures: (CheckResult & { monitor_id: string; monitor_name: string })[];
  limits: { monitors: number; used: number };
}

export const ERROR_CATEGORY_TEXT: Record<number, string> = {
  0: 'OK',
  1: 'Timed out',
  2: 'DNS lookup failed',
  3: 'TLS error',
  4: 'Connection failed',
  5: 'Unexpected HTTP status',
  6: 'Keyword check failed',
  7: 'Redirect left the verified domain',
  8: 'Too many redirects',
  9: 'Response too large to inspect',
  10: 'Internal monitoring error',
  11: 'Heartbeat missed',
  12: 'URL not allowed',
  13: 'Domain not verified',
};
