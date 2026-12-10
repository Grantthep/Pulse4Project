import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ResponseChart } from '../components/ResponseChart';
import { formatMs, formatUptime, StateBadge, timeAgo } from '../components/status';
import { initialValues, toBody, validate } from '../pages/app/monitor-form';

describe('status helpers', () => {
  it('formats uptime, latency and relative time', () => {
    expect(formatUptime(null)).toBe('—');
    expect(formatUptime(99.999)).toBe('100%');
    expect(formatUptime(98.5)).toBe('98.50%');
    expect(formatMs(85.4)).toBe('85 ms');
    expect(formatMs(1530)).toBe('1.53 s');
    const now = Date.parse('2026-12-10T12:00:00Z');
    expect(timeAgo('2026-12-10T11:58:00Z', now)).toBe('2m ago');
    expect(timeAgo(null, now)).toBe('never');
  });
  it('labels state with text, not color alone', () => {
    render(<StateBadge state="down" />);
    expect(screen.getByText('Down')).toBeInTheDocument();
  });
});

describe('monitor form', () => {
  it('builds a keyword monitor body and forces GET', () => {
    const v = {
      ...initialValues(),
      type: 'keyword' as const,
      name: 'Home',
      url: 'https://mysite.com',
      keyword: 'Welcome',
      method: 'HEAD' as const,
    };
    expect(validate(v, 'create')).toEqual({});
    expect(toBody(v, 'create')).toMatchObject({
      type: 'keyword',
      method: 'GET',
      keyword: 'Welcome',
      latency_threshold_ms: null,
    });
  });
  it('reports missing fields', () => {
    const errs = validate({ ...initialValues(), name: '', type: 'keyword' }, 'create');
    expect(errs.name).toBeTruthy();
    expect(errs.keyword).toBeTruthy();
  });
  it('heartbeat bodies carry no URL', () => {
    expect(
      toBody({ ...initialValues(), type: 'heartbeat', name: 'Backup' }, 'create'),
    ).not.toHaveProperty('url');
  });
});

describe('ResponseChart', () => {
  it('shows an empty message and an accessible chart', () => {
    const { rerender } = render(<ResponseChart data={[]} range="24h" now={Date.now()} />);
    expect(screen.getByText(/No checks in this range/)).toBeInTheDocument();
    const t = new Date(Date.now() - 3_600_000).toISOString();
    rerender(
      <ResponseChart
        data={[{ t, checks: 3, failures: 1, avg_ms: 120, max_ms: 300 }]}
        range="24h"
        now={Date.now()}
      />,
    );
    expect(
      screen.getByRole('img', { name: /Average response time over the last 24 hours/ }),
    ).toBeInTheDocument();
  });
});
