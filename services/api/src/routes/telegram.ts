import { Hono } from 'hono';
import type { AppDeps, AppEnv } from '../app';

/**
 * Telegram bot webhook: POST /telegram/webhook. Telegram sends X-Telegram-Bot-Api-Secret-Token,
 * which must equal TELEGRAM_WEBHOOK_SECRET (set when registering the webhook with setWebhook).
 * The only command handled is "/start <code>", which links the chat to a pending channel.
 * Always answers 200 so Telegram does not retry; replies to the user are not sent from here
 * (the monitor Worker owns the bot token's send budget), the web app shows the linked state.
 */
export function telegramRoutes(deps: AppDeps) {
  const r = new Hono<AppEnv>();
  r.post('/telegram/webhook', async (c) => {
    const expected = c.env.TELEGRAM_WEBHOOK_SECRET;
    const got = c.req.header('x-telegram-bot-api-secret-token') ?? '';
    if (!expected || !timingSafeEqual(got, expected)) return c.body(null, 401);
    const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
    if (!(await deps.getRateLimiter(c.env).allow('sensitive', `tg:${ip}`)))
      return c.body(null, 200);

    let update: {
      message?: {
        text?: string;
        chat?: { id?: number; title?: string; first_name?: string; username?: string };
      };
    };
    try {
      update = await c.req.json();
    } catch {
      return c.body(null, 200);
    }
    const text = update.message?.text ?? '';
    const chat = update.message?.chat;
    const m = /^\/start(?:@\w+)?\s+([A-Za-z0-9]{10})\s*$/.exec(text);
    if (!m || typeof chat?.id !== 'number') return c.body(null, 200);
    const title = chat.title ?? chat.username ?? chat.first_name ?? 'Telegram chat';
    const [row] = await c
      .get('db')
      .asAnon(
        (tx) =>
          tx<
            { name: string | null }[]
          >`select app.link_telegram_chat(${m[1]!}, ${chat.id!}, ${title}) as name`,
      );
    c.get('log').info('telegram_link', { linked: Boolean(row?.name) });
    return c.body(null, 200);
  });
  return r;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
