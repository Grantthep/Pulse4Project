import type {
  Agent,
  ApiKey,
  MaintenanceWindow,
  StatusPage,
  Usage,
  MonthlyReport,
  AgentMetricPoint,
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

// ---- Incidents and notifications (Phase 3) ----
export type IncidentStatus = 'investigating' | 'identified' | 'monitoring' | 'resolved';
export type IncidentSeverity = 'minor' | 'major' | 'critical';
export interface Incident {
  id: string;
  monitor_id: string | null;
  monitor_name: string | null;
  title: string;
  status: IncidentStatus;
  severity: IncidentSeverity;
  auto: boolean;
  cause: string | null;
  started_at: string;
  acknowledged_at: string | null;
  acknowledged_by_email: string | null;
  assignee_id: string | null;
  assignee_email: string | null;
  resolved_at: string | null;
  postmortem: string | null;
}
export interface IncidentEvent {
  id: number;
  kind: string;
  body: string | null;
  public: boolean;
  actor_email: string | null;
  created_at: string;
}
export interface Channel {
  id: string;
  type: 'discord' | 'telegram';
  name: string;
  enabled: boolean;
  notify_on: string[];
  monitor_ids: string[] | null;
  secret_hint: string | null;
  telegram_linked: boolean;
  telegram_chat_title: string | null;
  link_expires_at: string | null;
  disabled_reason: string | null;
  created_at: string;
}
export interface TelegramLink {
  code: string;
  command: string;
  deep_link: string | null;
  expires_in_s: number;
}
export interface Delivery {
  id: number;
  channel_id: string;
  channel_name: string;
  incident_id: string | null;
  event: string;
  status: 'pending' | 'sending' | 'sent' | 'failed';
  attempts: number;
  last_error: string | null;
  sent_at: string | null;
  created_at: string;
}

export const reliabilityKeys = {
  incidents: (org: string, status?: string) => ['org', org, 'incidents', status ?? 'all'] as const,
  incident: (org: string, id: string) => ['org', org, 'incident', id] as const,
  channels: (org: string) => ['org', org, 'channels'] as const,
  deliveries: (org: string) => ['org', org, 'deliveries'] as const,
};

export const useIncidents = (org: string, status?: 'open' | 'resolved') =>
  useQuery({
    queryKey: reliabilityKeys.incidents(org, status),
    queryFn: () =>
      api<{ data: Incident[] }>(`/v1/orgs/${org}/incidents${status ? `?status=${status}` : ''}`),
    ...LIVE,
  });
export const useIncident = (org: string, id: string) =>
  useQuery({
    queryKey: reliabilityKeys.incident(org, id),
    queryFn: () =>
      api<{ incident: Incident; events: IncidentEvent[] }>(`/v1/orgs/${org}/incidents/${id}`),
    ...LIVE,
  });
export const useChannels = (org: string, enabled: boolean) =>
  useQuery({
    queryKey: reliabilityKeys.channels(org),
    queryFn: () => api<{ data: Channel[] }>(`/v1/orgs/${org}/channels`),
    enabled,
  });
export const useDeliveries = (org: string, enabled: boolean) =>
  useQuery({
    queryKey: reliabilityKeys.deliveries(org),
    queryFn: () => api<{ data: Delivery[] }>(`/v1/orgs/${org}/deliveries?limit=50`),
    enabled,
    ...LIVE,
  });

// ---- Server agents (Phase 4) ----
export const agentKeys = {
  agents: (org: string) => ['org', org, 'agents'] as const,
  agent: (org: string, id: string) => ['org', org, 'agents', id] as const,
  metrics: (org: string, id: string, range: string) =>
    ['org', org, 'agents', id, 'metrics', range] as const,
};
export const useAgents = (org: string) =>
  useQuery({
    queryKey: agentKeys.agents(org),
    queryFn: () => api<{ data: Agent[] }>(`/v1/orgs/${org}/agents`),
    ...LIVE,
  });
export const useAgent = (org: string, id: string) =>
  useQuery({
    queryKey: agentKeys.agent(org, id),
    queryFn: () => api<Agent>(`/v1/orgs/${org}/agents/${id}`),
    ...LIVE,
  });
export const useAgentMetrics = (org: string, id: string, range: '24h' | '7d' | '30d') =>
  useQuery({
    queryKey: agentKeys.metrics(org, id, range),
    queryFn: () =>
      api<{ data: AgentMetricPoint[] }>(`/v1/orgs/${org}/agents/${id}/metrics?range=${range}`),
    ...LIVE,
  });

// ---- Status pages, maintenance, API keys, usage (Phase 5) ----
export const saasKeys = {
  pages: (org: string) => ['org', org, 'status-pages'] as const,
  maintenance: (org: string) => ['org', org, 'maintenance'] as const,
  apiKeys: (org: string) => ['org', org, 'api-keys'] as const,
  usage: (org: string) => ['org', org, 'usage'] as const,
  report: (org: string, month: string) => ['org', org, 'report', month] as const,
};
export const useStatusPages = (org: string) =>
  useQuery({
    queryKey: saasKeys.pages(org),
    queryFn: () => api<{ data: StatusPage[] }>(`/v1/orgs/${org}/status-pages`),
  });
export const useMaintenance = (org: string) =>
  useQuery({
    queryKey: saasKeys.maintenance(org),
    queryFn: () => api<{ data: MaintenanceWindow[] }>(`/v1/orgs/${org}/maintenance`),
    ...LIVE,
  });
export const useApiKeys = (org: string, enabled: boolean) =>
  useQuery({
    queryKey: saasKeys.apiKeys(org),
    queryFn: () => api<{ data: ApiKey[] }>(`/v1/orgs/${org}/api-keys`),
    enabled,
  });
export const useUsage = (org: string) =>
  useQuery({
    queryKey: saasKeys.usage(org),
    queryFn: () => api<Usage>(`/v1/orgs/${org}/usage`),
  });
export const useMonthlyReport = (org: string, month: string) =>
  useQuery({
    queryKey: saasKeys.report(org, month),
    queryFn: () => api<MonthlyReport>(`/v1/orgs/${org}/reports/monthly?month=${month}`),
  });
