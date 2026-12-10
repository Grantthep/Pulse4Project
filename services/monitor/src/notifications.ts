import {
  decryptSecret,
  importSecretKey,
  renderAlert,
  sendDiscord,
  sendTelegram,
  type AlertPayload,
  type SendResult,
} from '@cloudpulse/core';
import type { ClaimedDelivery, DeliveryResult, WorkerDb } from './db';

export interface NotifyOptions {
  limit: number;
  appOrigin: string;
  channelSecretKey?: string;
  telegramBotToken?: string;
  fetch: typeof fetch;
  log?: (event: string, data: Record<string, unknown>) => void;
}

async function deliver(
  d: ClaimedDelivery,
  key: CryptoKey | null,
  opts: NotifyOptions,
): Promise<SendResult> {
  const alert = renderAlert(d.payload as AlertPayload, opts.appOrigin);
  if (d.channel_type === 'discord') {
    if (!key || !d.secret_ciphertext || !d.payload.org_id)
      return { ok: false, error: 'Discord is not configured on the server' };
    let url: string;
    try {
      url = await decryptSecret(key, d.secret_ciphertext, d.payload.org_id);
    } catch {
      return {
        ok: false,
        error: 'Stored webhook could not be decrypted. Re-enter it.',
        disable_channel: true,
      };
    }
    return sendDiscord(url, alert, opts.fetch);
  }
  if (!opts.telegramBotToken)
    return { ok: false, error: 'Telegram is not configured on the server' };
  if (!d.telegram_chat_id)
    return { ok: false, error: 'Telegram chat not linked', disable_channel: true };
  return sendTelegram(opts.telegramBotToken, d.telegram_chat_id, alert, opts.fetch);
}

/** Sends due notifications from the outbox. Never logs webhook URLs, tokens or payload text. */
export async function dispatchNotifications(
  db: WorkerDb,
  opts: NotifyOptions,
): Promise<{ sent: number; failed: number; subrequests: number }> {
  const due = await db.claimDeliveries(opts.limit);
  if (due.length === 0) return { sent: 0, failed: 0, subrequests: 0 };
  const key = opts.channelSecretKey ? await importSecretKey(opts.channelSecretKey) : null;
  const results: DeliveryResult[] = [];
  for (const d of due) {
    let r: SendResult;
    try {
      r = await deliver(d, key, opts);
    } catch {
      r = { ok: false, error: 'Unexpected error while sending' };
    }
    results.push({ id: d.id, ...r });
    opts.log?.('notification', {
      delivery_id: d.id,
      channel_type: d.channel_type,
      attempt: d.attempts,
      ok: r.ok,
      error: r.error ?? null,
    });
  }
  await db.completeDeliveries(results);
  const sent = results.filter((r) => r.ok).length;
  return { sent, failed: results.length - sent, subrequests: due.length };
}
