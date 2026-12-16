/**
 * Discord and Telegram senders. Both only ever talk to fixed provider hosts.
 * Results tell the outbox what to do next: done, retry (optionally after N seconds) or disable.
 */

export const DISCORD_WEBHOOK_RE =
  /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/(\d{15,22})\/([A-Za-z0-9_-]{30,100})$/;

export function isDiscordWebhookUrl(url: string): boolean {
  return DISCORD_WEBHOOK_RE.test(url.trim());
}

/** "…abcd" style hint so users can tell webhooks apart without seeing them. */
export function secretHint(secret: string): string {
  return `…${secret.slice(-4)}`;
}

export interface AlertPayload {
  event: 'incident_opened' | 'incident_resolved' | 'test';
  org_name?: string;
  org_id?: string;
  incident_id?: string;
  title?: string;
  severity?: string;
  cause?: string | null;
  monitor_name?: string | null;
  monitor_host?: string | null;
  started_at?: string;
  resolved_at?: string | null;
}

export interface SendResult {
  ok: boolean;
  error?: string;
  retry_after_s?: number;
  disable_channel?: boolean;
}

function duration(from?: string, to?: string | null): string | null {
  if (!from || !to) return null;
  const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}

/** Strips characters that would let a monitor name ping @everyone or break formatting. */
function clean(s: string | null | undefined, max = 120): string {
  return (s ?? '')
    .replace(/@/g, '@​')
    .replace(/[`*_~|<>[\]]/g, '')
    .slice(0, max);
}

export interface RenderedAlert {
  title: string;
  lines: string[];
  link: string | null;
  color: number;
}

export function renderAlert(p: AlertPayload, appOrigin: string): RenderedAlert {
  const link =
    p.incident_id && p.org_id
      ? `${appOrigin}/app/orgs/${p.org_id}/incidents/${p.incident_id}`
      : null;
  if (p.event === 'test') {
    return {
      title: 'CloudPulse test message',
      lines: [`Notifications from ${clean(p.org_name)} will arrive here.`],
      link: null,
      color: 0x3b82f6,
    };
  }
  const what = clean(p.monitor_name) || clean(p.title);
  if (p.event === 'incident_opened') {
    return {
      title: `🔴 ${what} is down`,
      lines: [
        p.cause ? `Cause: ${clean(p.cause)}` : '',
        p.monitor_host ? `Host: ${clean(p.monitor_host)}` : '',
        p.severity ? `Severity: ${clean(p.severity)}` : '',
        `Organization: ${clean(p.org_name)}`,
      ].filter(Boolean),
      link,
      color: 0xdc2626,
    };
  }
  const d = duration(p.started_at, p.resolved_at);
  return {
    title: `✅ ${what} is back up`,
    lines: [d ? `Down for ${d}` : '', `Organization: ${clean(p.org_name)}`].filter(Boolean),
    link,
    color: 0x16a34a,
  };
}

async function retryAfterFrom(
  res: Response,
  jsonKey: 'retry_after' | 'parameters.retry_after',
): Promise<number | undefined> {
  const header = Number(res.headers.get('retry-after'));
  try {
    const body = (await res.json()) as {
      retry_after?: number;
      parameters?: { retry_after?: number };
    };
    const v = jsonKey === 'retry_after' ? body.retry_after : body.parameters?.retry_after;
    if (typeof v === 'number' && Number.isFinite(v)) return Math.ceil(v);
  } catch {
    /* no JSON body */
  }
  return Number.isFinite(header) && header > 0 ? Math.ceil(header) : undefined;
}

export async function sendDiscord(
  webhookUrl: string,
  alert: RenderedAlert,
  f: typeof fetch,
): Promise<SendResult> {
  if (!isDiscordWebhookUrl(webhookUrl))
    return { ok: false, error: 'Invalid Discord webhook URL', disable_channel: true };
  let res: Response;
  try {
    res = await f(`${webhookUrl}?wait=true`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        username: 'CloudPulse',
        allowed_mentions: { parse: [] },
        embeds: [
          {
            title: alert.title,
            description: alert.lines.join('\n'),
            color: alert.color,
            ...(alert.link ? { url: alert.link } : {}),
            timestamp: new Date().toISOString(),
          },
        ],
      }),
    });
  } catch {
    return { ok: false, error: 'Could not reach Discord' };
  }
  if (res.ok) {
    res.body?.cancel().catch(() => {});
    return { ok: true };
  }
  if (res.status === 429)
    return {
      ok: false,
      error: 'Discord rate limit (429)',
      retry_after_s: await retryAfterFrom(res, 'retry_after'),
    };
  res.body?.cancel().catch(() => {});
  if (res.status === 404 || res.status === 401) {
    return {
      ok: false,
      error: `Discord webhook no longer exists (${res.status}). Channel disabled.`,
      disable_channel: true,
    };
  }
  return { ok: false, error: `Discord returned HTTP ${res.status}` };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function sendTelegram(
  botToken: string,
  chatId: number | string,
  alert: RenderedAlert,
  f: typeof fetch,
): Promise<SendResult> {
  const text = [
    `<b>${escapeHtml(alert.title)}</b>`,
    ...alert.lines.map(escapeHtml),
    ...(alert.link ? [`<a href="${escapeHtml(alert.link)}">Open in CloudPulse</a>`] : []),
  ].join('\n');
  let res: Response;
  try {
    res = await f(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      }),
    });
  } catch {
    return { ok: false, error: 'Could not reach Telegram' };
  }
  if (res.ok) {
    res.body?.cancel().catch(() => {});
    return { ok: true };
  }
  if (res.status === 429)
    return {
      ok: false,
      error: 'Telegram rate limit (429)',
      retry_after_s: await retryAfterFrom(res, 'parameters.retry_after'),
    };
  res.body?.cancel().catch(() => {});
  if (res.status === 403 || res.status === 400) {
    return {
      ok: false,
      error: `Telegram refused the chat (${res.status}): the bot was removed or the chat is gone. Channel disabled.`,
      disable_channel: true,
    };
  }
  if (res.status === 401)
    return { ok: false, error: 'Telegram bot token is invalid (operator configuration)' };
  return { ok: false, error: `Telegram returned HTTP ${res.status}` };
}
