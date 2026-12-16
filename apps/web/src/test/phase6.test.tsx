import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatMinutes, formatUptime, monthLabel, ReportTable } from '../pages/app/reports';
import { askLocalModel, DEFAULT_ASSISTANT, loadAssistant, saveAssistant } from '../lib/assistant';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('reports', () => {
  it('formats uptime, downtime and month labels', () => {
    expect(formatUptime(null)).toBe('No data');
    expect(formatUptime(100)).toBe('100%');
    expect(formatUptime(99.5)).toBe('99.500%');
    expect(formatMinutes(0)).toBe('0 min');
    expect(formatMinutes(42.5)).toBe('42.5 min');
    expect(formatMinutes(135)).toBe('2 h 15 min');
    expect(monthLabel('2026-11')).toMatch(/2026/);
  });

  it('renders one row per monitor with text values', () => {
    render(
      <ReportTable
        rows={[
          {
            monitor_id: 'a',
            name: 'Website',
            type: 'http',
            checks: 8640,
            failures: 3,
            uptime_pct: 99.965,
            avg_ms: 210,
            max_ms: 900,
            incidents: 1,
            downtime_minutes: 4,
          },
        ]}
      />,
    );
    const row = screen.getByRole('row', { name: /Website/ });
    expect(within(row).getByText('99.965%')).toBeInTheDocument();
    expect(within(row).getByText('210 ms')).toBeInTheDocument();
    expect(within(row).getByText('4 min')).toBeInTheDocument();
  });
});

describe('local assistant settings', () => {
  it('is off by default', () => {
    expect(loadAssistant()).toEqual(DEFAULT_ASSISTANT);
    expect(loadAssistant().enabled).toBe(false);
  });

  it('refuses a tampered non-loopback URL', () => {
    localStorage.setItem(
      'cp-assistant',
      JSON.stringify({ enabled: true, url: 'https://evil.example', model: 'x' }),
    );
    const s = loadAssistant();
    expect(s.enabled).toBe(false);
    expect(s.url).toBe('http://localhost:11434');
  });

  it('round-trips valid settings', () => {
    saveAssistant({ enabled: true, url: 'http://127.0.0.1:11434', model: 'qwen2.5:3b' });
    expect(loadAssistant()).toEqual({
      enabled: true,
      url: 'http://127.0.0.1:11434',
      model: 'qwen2.5:3b',
    });
  });

  it('only calls loopback and sends the given prompt without credentials', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ response: ' ok ' })));
    vi.stubGlobal('fetch', fetchMock);
    const out = await askLocalModel(
      { enabled: true, url: 'http://localhost:11434', model: 'llama3.2:3b' },
      { system: 's', prompt: 'p' },
    );
    expect(out).toBe('ok');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/api/generate');
    expect(init.credentials).toBe('omit');
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: 'llama3.2:3b',
      prompt: 'p',
      stream: false,
    });
    await expect(
      askLocalModel(
        { enabled: true, url: 'https://evil.example', model: 'x' },
        { system: '', prompt: '' },
      ),
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
