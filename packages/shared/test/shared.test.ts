import { describe, expect, it } from 'vitest';
import { canAssignRole, hasRole } from '../src/roles';
import {
  acceptInvitationSchema,
  createInvitationSchema,
  slugSchema,
  updateMeSchema,
} from '../src/schemas';

describe('roles', () => {
  it('orders roles', () => {
    expect(hasRole('owner', 'admin')).toBe(true);
    expect(hasRole('member', 'admin')).toBe(false);
    expect(hasRole('viewer', 'viewer')).toBe(true);
  });
  it('only owners can assign owner', () => {
    expect(canAssignRole('owner', 'owner')).toBe(true);
    expect(canAssignRole('admin', 'owner')).toBe(false);
    expect(canAssignRole('admin', 'member')).toBe(true);
    expect(canAssignRole('member', 'viewer')).toBe(false);
  });
});

describe('schemas', () => {
  it('validates slugs', () => {
    expect(slugSchema.safeParse('acme-co').success).toBe(true);
    expect(slugSchema.parse('  Acme-Co ')).toBe('acme-co');
    for (const bad of ['ab', '-acme', 'acme-', 'ac--me', 'ac_me', 'a'.repeat(41)]) {
      expect(slugSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
  it('cannot invite as owner', () => {
    expect(createInvitationSchema.safeParse({ email: 'a@b.co', role: 'owner' }).success).toBe(
      false,
    );
    expect(createInvitationSchema.parse({ email: ' A@B.co ', role: 'viewer' }).email).toBe(
      'a@b.co',
    );
  });
  it('validates invitation token format', () => {
    expect(acceptInvitationSchema.safeParse({ token: 'cpi_' + 'a'.repeat(43) }).success).toBe(true);
    expect(acceptInvitationSchema.safeParse({ token: 'cpi_short' }).success).toBe(false);
  });
  it('rejects unknown time zones and empty updates', () => {
    expect(updateMeSchema.safeParse({ time_zone: 'Asia/Bangkok' }).success).toBe(true);
    expect(updateMeSchema.safeParse({ time_zone: 'Mars/Olympus' }).success).toBe(false);
    expect(updateMeSchema.safeParse({}).success).toBe(false);
  });
});
