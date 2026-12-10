import type {
  CheckResult,
  DashboardSummary,
  Domain,
  Monitor,
  MonitorStats,
  SeriesPoint,
} from '@cloudpulse/shared';
import type { AuditLogEntry, Invitation, Me, Member, Page, Role } from '@cloudpulse/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export interface OrgDetail {
  id: string;
  name: string;
  slug: string;
  role: Role;
  plan: {
    id: string;
    name: string;
    limits: Record<string, number>;
    features: Record<string, boolean>;
  };
  member_count: number;
  created_at: string;
}

export const keys = {
  me: ['me'] as const,
  org: (id: string) => ['org', id] as const,
  members: (id: string) => ['org', id, 'members'] as const,
  invitations: (id: string) => ['org', id, 'invitations'] as const,
  audit: (id: string) => ['org', id, 'audit'] as const,
};

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: () => api<Me>('/v1/me') });
export const useOrg = (id: string) =>
  useQuery({ queryKey: keys.org(id), queryFn: () => api<OrgDetail>(`/v1/orgs/${id}`) });
export const useMembers = (id: string) =>
  useQuery({
    queryKey: keys.members(id),
    queryFn: () => api<{ data: Member[] }>(`/v1/orgs/${id}/members`),
  });
export const useInvitations = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: keys.invitations(id),
    queryFn: () => api<{ data: Invitation[] }>(`/v1/orgs/${id}/invitations`),
    enabled,
  });
export type AuditRow = AuditLogEntry & { actor_email: string | null };
export const fetchAudit = (id: string, cursor?: string) =>
  api<Page<AuditRow>>(
    `/v1/orgs/${id}/audit-logs?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
  );

// ---- Monitoring (Phase 2) ----

export type DomainWithInstructions = Domain & {
  instructions: { record_name?: string; file_url?: string; value: string };
};

export const monitorKeys = {
  domains: (org: string) => ['org', org, 'domains'] as const,
  monitors: (org: string) => ['org', org, 'monitors'] as const,
  monitor: (org: string, id: string) => ['org', org, 'monitors', id] as const,
  series: (org: string, id: string, range: string) =>
    ['org', org, 'monitors', id, 'series', range] as const,
  results: (org: string, id: string, failuresOnly: boolean) =>
    ['org', org, 'monitors', id, 'results', failuresOnly] as const,
  dashboard: (org: string) => ['org', org, 'dashboard'] as const,
};

/** Monitoring data refreshes every minute while the tab is visible (checks run every 5 minutes). */
const LIVE = { refetchInterval: 60_000, refetchIntervalInBackground: false } as const;

export const useDomains = (org: string) =>
  useQuery({
    queryKey: monitorKeys.domains(org),
    queryFn: () => api<{ data: DomainWithInstructions[] }>(`/v1/orgs/${org}/domains`),
  });
export const useMonitors = (org: string) =>
  useQuery({
    queryKey: monitorKeys.monitors(org),
    queryFn: () => api<{ data: Monitor[] }>(`/v1/orgs/${org}/monitors`),
    ...LIVE,
  });
export const useMonitor = (org: string, id: string) =>
  useQuery({
    queryKey: monitorKeys.monitor(org, id),
    queryFn: () => api<{ monitor: Monitor; stats: MonitorStats }>(`/v1/orgs/${org}/monitors/${id}`),
    ...LIVE,
  });
export const useSeries = (org: string, id: string, range: '24h' | '7d') =>
  useQuery({
    queryKey: monitorKeys.series(org, id, range),
    queryFn: () =>
      api<{ data: SeriesPoint[] }>(`/v1/orgs/${org}/monitors/${id}/series?range=${range}`),
    ...LIVE,
  });
export const fetchResults = (org: string, id: string, failuresOnly: boolean, before?: string) =>
  api<{ data: CheckResult[]; next_before: string | null }>(
    `/v1/orgs/${org}/monitors/${id}/results?limit=50${failuresOnly ? '&failures_only=true' : ''}${
      before ? `&before=${encodeURIComponent(before)}` : ''
    }`,
  );
export const useDashboard = (org: string) =>
  useQuery({
    queryKey: monitorKeys.dashboard(org),
    queryFn: () => api<DashboardSummary>(`/v1/orgs/${org}/dashboard`),
    ...LIVE,
  });
