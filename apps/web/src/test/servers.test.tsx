import type { Agent } from '@cloudpulse/shared';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { PercentChart } from '../components/PercentChart';
import { AgentStatusBadge, AgentTable } from '../pages/app/servers';

const agent: Agent = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'web-1',
  token_prefix: 'abcd1234',
  status: 'offline',
  revoked_at: null,
  last_seen_at: new Date(Date.now() - 20 * 60_000).toISOString(),
  version: '0.4.0',
  hostname: 'web-1.internal',
  os: 'linux',
  platform: 'Ubuntu 24.04',
  arch: 'amd64',
  health: { buffered: 5, dropped: 0, last_error: null },
  last_sample: { ts: new Date().toISOString(), cpu_pct: 12.4, mem_pct: 61.2, disk_pct: 80 },
  cpu_alert_pct: 90,
  mem_alert_pct: 90,
  disk_alert_pct: 90,
  offline_after_s: 900,
  open_incidents: 1,
  created_at: new Date().toISOString(),
};

describe('servers', () => {
  it('labels agent status with text', () => {
    render(<AgentStatusBadge status="offline" />);
    expect(screen.getByText('Offline')).toBeInTheDocument();
  });
  it('lists agents with latest readings and open incidents', () => {
    render(
      <MemoryRouter>
        <AgentTable orgId="o" agents={[agent]} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'web-1' })).toHaveAttribute(
      'href',
      `/app/orgs/o/servers/${agent.id}`,
    );
    expect(screen.getByText('12%')).toBeInTheDocument();
    expect(screen.getByText('80%')).toBeInTheDocument();
    expect(screen.getByText('1 open')).toBeInTheDocument();
  });
  it('percent chart handles empty data and shows the threshold', () => {
    const now = Date.now();
    const { rerender } = render(
      <PercentChart title="CPU" data={[]} spanMs={86_400_000} now={now} threshold={90} />,
    );
    expect(screen.getByText('No data in this range')).toBeInTheDocument();
    rerender(
      <PercentChart
        title="CPU"
        data={[{ t: new Date(now - 60_000).toISOString(), v: 40 }]}
        spanMs={86_400_000}
        now={now}
        threshold={90}
      />,
    );
    expect(screen.getByRole('img', { name: 'CPU, percent' })).toBeInTheDocument();
    expect(screen.getByText('Dashed line: alert at 90%')).toBeInTheDocument();
  });
});
