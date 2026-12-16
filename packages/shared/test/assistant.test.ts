import { describe, expect, it } from 'vitest';
import { buildIncidentPrompt, ollamaUrlSchema, redact } from '../src/assistant';

const SECRETS = [
  'https://api.acme-internal.example/health?token=abc123',
  'api.acme-internal.example',
  'token=abc123',
  '?token=',
  '10.0.12.7',
  'fe80::1ff:fe23:4567:890a',
  'oncall@acme.example',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
  'cpk_ab12cd34_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG',
  'cpa_zz99yy88_secretsecretsecret',
  'Bearer s3cr3t-value',
  'hunter2',
  'https://discord.com/api/webhooks/123/abcdef',
  'deadbeefdeadbeefdeadbeefdeadbeef',
];

describe('redact', () => {
  it('removes URLs, query strings, hosts, IPs, emails, header values and tokens', () => {
    const text = [
      'GET https://api.acme-internal.example/health?token=abc123 failed',
      'host api.acme-internal.example resolved to 10.0.12.7 and fe80::1ff:fe23:4567:890a',
      'paged oncall@acme.example',
      'Authorization: Bearer s3cr3t-value',
      'cookie=session-abc; password: hunter2',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
      'key cpk_ab12cd34_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG and cpa_zz99yy88_secretsecretsecret',
      'webhook https://discord.com/api/webhooks/123/abcdef',
      'hash deadbeefdeadbeefdeadbeefdeadbeef',
      'path /health?token=abc123',
    ].join('\n');
    const out = redact(text);
    for (const s of SECRETS) expect(out).not.toContain(s);
    expect(out).not.toMatch(/\?[^\s]*=/);
    expect(out).toContain('[url]');
    expect(out).toContain('[ip]');
    expect(out).toContain('[email]');
  });

  it('keeps ordinary incident language', () => {
    expect(redact('Connection timed out after 3 failed checks (HTTP 503)')).toBe(
      'Connection timed out after 3 failed checks (HTTP 503)',
    );
  });

  it('is idempotent', () => {
    const once = redact('see https://x.example/a?b=c and 1.2.3.4');
    expect(redact(once)).toBe(once);
  });
});

describe('buildIncidentPrompt', () => {
  it('uses only allowed fields and contains no secret strings', () => {
    const { system, prompt } = buildIncidentPrompt({
      title: 'api.acme-internal.example is down',
      monitor_name: 'Billing https://api.acme-internal.example/health?token=abc123',
      severity: 'major',
      status: 'investigating',
      cause: 'Unexpected HTTP status',
      started_at: '2026-12-16T10:00:00Z',
      resolved_at: null,
      events: [
        {
          kind: 'note',
          body: 'Authorization: Bearer s3cr3t-value from 10.0.12.7',
          created_at: '2026-12-16T10:05:00Z',
        },
        {
          kind: 'note',
          body: 'Asked oncall@acme.example, key cpk_ab12cd34_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG',
          created_at: '2026-12-16T10:06:00Z',
        },
      ],
    });
    const all = system + prompt;
    for (const s of SECRETS) expect(all).not.toContain(s);
    expect(prompt).toContain('Severity: major');
    expect(prompt).toContain('Detected cause: Unexpected HTTP status');
    expect(prompt).toContain('Timeline:');
  });

  it('caps the timeline at 30 events and long bodies at 500 characters', () => {
    const events = Array.from({ length: 40 }, (_, n) => ({
      kind: 'note',
      body: `${'word '.repeat(200)}${n}`,
      created_at: '2026-12-16T10:00:00Z',
    }));
    const { prompt } = buildIncidentPrompt({
      title: 't',
      monitor_name: null,
      severity: 'minor',
      status: 'resolved',
      cause: null,
      started_at: '2026-12-16T10:00:00Z',
      resolved_at: '2026-12-16T11:00:00Z',
      events,
    });
    expect(prompt.split('\n').filter((l) => l.startsWith('- ')).length).toBe(30);
    expect(prompt.length).toBeLessThan(30 * 520 + 500);
  });
});

describe('ollamaUrlSchema', () => {
  it('accepts loopback on the Ollama port only', () => {
    expect(ollamaUrlSchema.parse('http://localhost:11434/')).toBe('http://localhost:11434');
    expect(ollamaUrlSchema.safeParse('http://127.0.0.1:11434').success).toBe(true);
    expect(ollamaUrlSchema.safeParse('http://192.168.1.5:11434').success).toBe(false);
    expect(ollamaUrlSchema.safeParse('https://ollama.example.com').success).toBe(false);
    expect(ollamaUrlSchema.safeParse('http://localhost:8080').success).toBe(false);
    expect(ollamaUrlSchema.safeParse('http://localhost.evil.example:11434').success).toBe(false);
  });
});
