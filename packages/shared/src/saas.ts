import { z } from 'zod';
import { slugSchema } from './schemas';

// ---- Status pages ----
export const statusPageSpecSchema = z.object({
  slug: slugSchema,
  title: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).nullable().optional(),
  accent_color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex color like #2563eb')
    .optional(),
  published: z.boolean().optional(),
  show_uptime: z.boolean().optional(),
});
export const createStatusPageSchema = statusPageSpecSchema;
export const updateStatusPageSchema = statusPageSpecSchema.partial();
export type CreateStatusPageInput = z.infer<typeof createStatusPageSchema>;

export const componentsSchema = z.object({
  components: z
    .array(
      z.object({
        monitor_id: z.string().uuid(),
        display_name: z.string().trim().min(1).max(80),
      }),
    )
    .max(50),
});

export interface StatusPage {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  accent_color: string;
  published: boolean;
  show_uptime: boolean;
  components: { monitor_id: string; display_name: string; monitor_name: string }[];
  created_at: string;
  updated_at: string;
}

export const PUBLIC_STATES = ['up', 'degraded', 'down', 'maintenance', 'unknown'] as const;
export type PublicState = (typeof PUBLIC_STATES)[number];
export const OVERALL_STATES = [
  'operational',
  'degraded',
  'major_outage',
  'maintenance',
  'unknown',
] as const;
export type OverallState = (typeof OVERALL_STATES)[number];

/** What `/v1/public/status/{slug}` returns. Contains no URLs, hosts, ids, timings or error text. */
export interface PublicStatus {
  title: string;
  description: string | null;
  accent_color: string;
  status: OverallState;
  components: {
    name: string;
    state: PublicState;
    uptime_30d: number | null;
    days: { date: string; uptime: number | null }[] | null;
  }[];
  incidents: {
    title: string;
    status: 'investigating' | 'identified' | 'monitoring' | 'resolved';
    started_at: string;
    resolved_at: string | null;
    updates: { body: string; at: string }[];
  }[];
  maintenance: {
    title: string;
    description: string | null;
    starts_at: string;
    ends_at: string;
    components: string[] | null;
  }[];
  generated_at: string;
}

// ---- Maintenance windows ----
const maintenanceBase = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).nullable().optional(),
  starts_at: z.string().datetime({ offset: true }),
  ends_at: z.string().datetime({ offset: true }),
  public: z.boolean().optional(),
  monitor_ids: z.array(z.string().uuid()).max(50).optional(),
});
const window7d = (v: { starts_at?: string; ends_at?: string }) =>
  !v.starts_at ||
  !v.ends_at ||
  (Date.parse(v.ends_at) > Date.parse(v.starts_at) &&
    Date.parse(v.ends_at) - Date.parse(v.starts_at) <= 7 * 86_400_000);
export const createMaintenanceSchema = maintenanceBase.refine(window7d, {
  message: 'The window must end after it starts and last at most 7 days.',
  path: ['ends_at'],
});
export const updateMaintenanceSchema = maintenanceBase.partial().refine(window7d, {
  message: 'The window must end after it starts and last at most 7 days.',
  path: ['ends_at'],
});
export interface MaintenanceWindow {
  id: string;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string;
  public: boolean;
  monitor_ids: string[];
  active: boolean;
  created_at: string;
}

// ---- API keys ----
export const API_KEY_SCOPES = ['read', 'write'] as const;
export const API_KEY_RE = /^cpk_([a-z0-9]{8})_([A-Za-z0-9_-]{43})$/;
export const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).max(2),
  expires_in_days: z.number().int().min(1).max(365).nullable().optional(),
});
export interface ApiKey {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string[];
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_by_email: string | null;
  created_at: string;
}

// ---- Usage ----
export interface Usage {
  plan_id: string;
  period_start: string;
  items: { key: string; used: number; limit: number }[];
  activity: {
    checks_this_month: number;
    notifications_sent_this_month: number;
    agent_samples_today: number;
  };
}

/** Billing is out of scope at $0: the only provider is "none" (ADR in ARCHITECTURE.md). */
export interface BillingProvider {
  readonly id: 'none';
  /** URL to change plan, or null when plans cannot be bought. */
  checkoutUrl(orgId: string, planId: string): string | null;
}
export const noBilling: BillingProvider = { id: 'none', checkoutUrl: () => null };
