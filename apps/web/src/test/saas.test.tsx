import type { PublicStatus } from '@cloudpulse/shared';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { keyStatus, UsageMeter } from '../pages/app/api-usage';
import { localToIso, windowError } from '../pages/app/maintenance';
import { PublicStatusView, UptimeBars } from '../pages/public/status';

const now = Date.parse('2026-12-17T12:00:00Z');
const payload: PublicStatus = {
  title: 'Acme status',
  description: null,
  accent_color: '#2563eb',
  status: 'major_outage',
  components: [
    {
      name: 'Payments',
      state: 'down',
      uptime_30d: 98.5,
      days: [
        { date: '2026-12-17', uptime: 50 },
        { date: '2026-12-16', uptime: 100 },
      ],
    },
  ],
  incidents: [
    {
      title: 'Payments: ongoing incident',
      status: 'investigating',
      started_at: '2026-12-17T11:00:00Z',
      resolved_at: null,
      updates: [{ body: 'We are looking into it.', at: '2026-12-17T11:05:00Z' }],
    },
  ],
  maintenance: [],
  generated_at: '2026-12-17T12:00:00Z',
};

describe('public status page', () => {
  it('renders the overall state, components and public updates with text labels', () => {
    const { container } = render(<PublicStatusView data={payload} now={now} />);
    expect(screen.getByText('Major outage')).toBeInTheDocument();
    expect(screen.getByText('Outage')).toBeInTheDocument();
    expect(screen.getByText('98.5% uptime')).toBeInTheDocument();
    expect(screen.getByText('We are looking into it.')).toBeInTheDocument();
    // The page renders only what the payload contains: no links out, no ids.
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.innerHTML).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });
  it('draws 30 day bars with accessible labels, empty for missing days', () => {
    render(<UptimeBars days={payload.components[0]!.days!} now={now} />);
    const bars = screen.getAllByRole('listitem');
    expect(bars).toHaveLength(30);
    expect(bars[29]).toHaveAccessibleName('2026-12-17: 50% uptime');
    expect(bars[0]).toHaveAccessibleName('2026-11-18: no data');
  });
});

describe('maintenance form helpers', () => {
  it('validates the window', () => {
    expect(windowError('', '')).toBe('Pick a start and an end.');
    expect(windowError('2026-12-17T10:00', '2026-12-17T09:00')).toMatch(/after/);
    expect(windowError('2026-12-01T10:00', '2026-12-17T09:00')).toMatch(/7 days/);
    expect(windowError('2026-12-17T10:00', '2026-12-17T12:00')).toBeNull();
    expect(localToIso('nope')).toBeNull();
  });
});

describe('usage and keys', () => {
  it('shows numbers next to the meter', () => {
    render(<UsageMeter label="Monitors" used={3} limit={5} />);
    expect(screen.getByText('3 of 5')).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: 'Monitors' })).toHaveAttribute('aria-valuenow', '3');
  });
  it('derives key status', () => {
    const k = {
      id: 'x',
      name: 'k',
      token_prefix: 'abcd1234',
      scopes: ['read'],
      expires_at: '2026-12-01T00:00:00Z',
      revoked_at: null,
      last_used_at: null,
      created_by_email: null,
      created_at: '2026-11-01T00:00:00Z',
    };
    expect(keyStatus(k, now)).toBe('Expired');
    expect(keyStatus({ ...k, expires_at: null }, now)).toBe('Active');
    expect(keyStatus({ ...k, revoked_at: '2026-12-02T00:00:00Z' }, now)).toBe('Revoked');
  });
});
