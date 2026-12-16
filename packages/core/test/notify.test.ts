import { describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret, importSecretKey } from '../src/crypto';
import {
  isDiscordWebhookUrl,
  renderAlert,
  secretHint,
  sendDiscord,
  sendTelegram,
} from '../src/notify';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i)));
const HOOK =
  'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJ_-0123456789';

describe('secret encryption', () => {
  it('round-trips and binds the org id', async () => {
    const key = await importSecretKey(KEY);
    const ct = await encryptSecret(key, HOOK, 'org-1');
    expect(ct).toMatch(/^v1:/);
    expect(ct).not.toContain('discord');
    expect(await decryptSecret(key, ct, 'org-1')).toBe(HOOK);
    await expect(decryptSecret(key, ct, 'org-2')).rejects.toThrow();
  });
  it('uses a fresh IV each time', async () => {
    const key = await importSecretKey(KEY);
    expect(await encryptSecret(key, 'x', 'o')).not.toBe(await encryptSecret(key, 'x', 'o'));
  });
  it('rejects short keys', async () => {
    await expect(importSecretKey(btoa('short'))).rejects.toThrow(/32 bytes/);
  });
});

describe('Discord', () => {
  it('validates webhook URLs', () => {
    expect(isDiscordWebhookUrl(HOOK)).toBe(true);
    expect(isDiscordWebhookUrl(HOOK.replace('discord.com', 'evil.com'))).toBe(false);
    expect(isDiscordWebhookUrl(HOOK.replace('https', 'http'))).toBe(false);
    expect(isDiscordWebhookUrl(HOOK + '/../x')).toBe(false);
    expect(secretHint(HOOK)).toBe('…6789');
  });

  const alert = renderAlert(
    {
      event: 'incident_opened',
      monitor_name: 'API @everyone',
      cause: 'Timed out',
      org_name: 'Acme',
      org_id: 'o',
      incident_id: 'i',
    },
    'https://app.test',
  );

  it('renders without mentions and links to the incident', () => {
    expect(alert.title).toBe('🔴 API @​everyone is down');
    expect(alert.link).toBe('https://app.test/app/orgs/o/incidents/i');
  });

  it('sends with mentions disabled', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 200 }));
    expect(await sendDiscord(HOOK, alert, f as unknown as typeof fetch)).toEqual({ ok: true });
    const body = JSON.parse(
      (f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.allowed_mentions).toEqual({ parse: [] });
  });

  it('honours retry_after on 429', async () => {
    const f = async () => Response.json({ retry_after: 12.4 }, { status: 429 });
    expect(await sendDiscord(HOOK, alert, f as typeof fetch)).toMatchObject({
      ok: false,
      retry_after_s: 13,
    });
  });

  it('disables the channel on 404 and never echoes the webhook URL', async () => {
    const r = await sendDiscord(
      HOOK,
      alert,
      (async () => new Response('', { status: 404 })) as typeof fetch,
    );
    expect(r).toMatchObject({ ok: false, disable_channel: true });
    expect(JSON.stringify(r)).not.toContain('webhooks');
  });

  it('retries on 5xx and network errors', async () => {
    expect(
      (
        await sendDiscord(
          HOOK,
          alert,
          (async () => new Response('', { status: 502 })) as typeof fetch,
        )
      ).disable_channel,
    ).toBeUndefined();
    expect(
      (
        await sendDiscord(HOOK, alert, (async () => {
          throw new Error('boom');
        }) as typeof fetch)
      ).error,
    ).toBe('Could not reach Discord');
  });
});

describe('Telegram', () => {
  const alert = renderAlert(
    {
      event: 'incident_resolved',
      monitor_name: '<b>x</b>',
      started_at: '2026-12-10T10:00:00Z',
      resolved_at: '2026-12-10T10:12:00Z',
      org_name: 'Acme',
    },
    'https://app.test',
  );
  it('escapes HTML and reports duration', async () => {
    const f = vi.fn(async () => Response.json({ ok: true }));
    expect(await sendTelegram('TOKEN', 42, alert, f as unknown as typeof fetch)).toEqual({
      ok: true,
    });
    const body = JSON.parse(
      (f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.text).toContain('Down for 12 min');
    expect(body.text).not.toContain('<b>x</b>');
  });
  it('escapes quotes so a link cannot break out of its href', async () => {
    const f = vi.fn(async () => Response.json({ ok: true }));
    await sendTelegram(
      'T',
      1,
      { ...alert, link: 'https://app.test/x" onclick="y' },
      f as unknown as typeof fetch,
    );
    const body = JSON.parse(
      (f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.text).toContain('href="https://app.test/x&quot; onclick=&quot;y"');
  });
  it('accepts a key with or without base64 padding', async () => {
    const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    await expect(importSecretKey(key)).resolves.toBeDefined();
    await expect(importSecretKey(key.replace(/=+$/, ''))).resolves.toBeDefined();
    await expect(importSecretKey(`${key}===`)).resolves.toBeDefined();
  });
  it('maps 429 parameters.retry_after and 403', async () => {
    expect(
      await sendTelegram('T', 1, alert, (async () =>
        Response.json({ parameters: { retry_after: 30 } }, { status: 429 })) as typeof fetch),
    ).toMatchObject({ retry_after_s: 30 });
    expect(
      await sendTelegram('T', 1, alert, (async () =>
        Response.json({}, { status: 403 })) as typeof fetch),
    ).toMatchObject({ disable_channel: true });
  });
  it('never puts the bot token in the error', async () => {
    const r = await sendTelegram('SECRET-TOKEN', 1, alert, (async () => {
      throw new Error('https://api.telegram.org/botSECRET-TOKEN failed');
    }) as typeof fetch);
    expect(JSON.stringify(r)).not.toContain('SECRET-TOKEN');
  });
});
