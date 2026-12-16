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

import { createDomainSchema, createMonitorSchema, updateMonitorSchema } from '../src/monitoring';

describe('monitoring schemas', () => {
  it('applies defaults to an http monitor', () => {
    const m = createMonitorSchema.parse({ type: 'http', name: 'Site', url: 'https://mysite.com' });
    expect(m).toMatchObject({
      interval_s: 300,
      method: 'GET',
      expected_status_min: 200,
      expected_status_max: 399,
      timeout_ms: 10000,
    });
  });
  it('rejects intervals below five minutes and keyword monitors without a keyword', () => {
    expect(
      createMonitorSchema.safeParse({
        type: 'http',
        name: 'x',
        url: 'https://a.com',
        interval_s: 60,
      }).success,
    ).toBe(false);
    expect(
      createMonitorSchema.safeParse({ type: 'keyword', name: 'x', url: 'https://a.com' }).success,
    ).toBe(false);
  });
  it('rejects inverted status ranges', () => {
    expect(
      createMonitorSchema.safeParse({
        type: 'http',
        name: 'x',
        url: 'https://a.com',
        expected_status_min: 400,
        expected_status_max: 200,
      }).success,
    ).toBe(false);
  });
  it('accepts heartbeats without a URL', () => {
    expect(createMonitorSchema.parse({ type: 'heartbeat', name: 'Backup job' }).type).toBe(
      'heartbeat',
    );
  });
  it('requires at least one field to update', () => {
    expect(updateMonitorSchema.safeParse({}).success).toBe(false);
    expect(updateMonitorSchema.safeParse({ name: 'New' }).success).toBe(true);
  });
  it('normalizes domains', () => {
    expect(createDomainSchema.parse({ domain: ' MySite.com ', method: 'dns_txt' }).domain).toBe(
      'mysite.com',
    );
    expect(
      createDomainSchema.safeParse({ domain: 'https://mysite.com', method: 'dns_txt' }).success,
    ).toBe(false);
  });
});
