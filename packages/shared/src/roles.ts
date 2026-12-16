/** Organization roles, ordered from least to most privileged. Mirrors the `member_role` enum in Postgres. */
export const ROLES = ['viewer', 'member', 'admin', 'owner'] as const;
export type Role = (typeof ROLES)[number];

export function roleRank(role: Role): number {
  return ROLES.indexOf(role);
}

/** True when `actual` is at least as privileged as `required`. */
export function hasRole(actual: Role, required: Role): boolean {
  return roleRank(actual) >= roleRank(required);
}

/**
 * Whether `actor` may assign `target` to someone. Only owners can grant or revoke ownership;
 * admins can manage viewer/member/admin.
 */
export function canAssignRole(actor: Role, target: Role): boolean {
  if (target === 'owner') return actor === 'owner';
  return hasRole(actor, 'admin');
}
