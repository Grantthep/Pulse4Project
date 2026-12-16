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
