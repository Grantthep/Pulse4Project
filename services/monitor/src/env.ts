export interface Env {
  DATABASE_URL?: string;
  HYPERDRIVE?: { connectionString: string };
  SHARD?: string;
  MAX_CHECKS?: string;
  CONCURRENCY?: string;
  LOG_LEVEL?: string;
  APP_ORIGIN?: string;
  NOTIFY_PER_RUN?: string;
  /** Secrets (wrangler secret put): AES key for channel secrets, and the Telegram bot token. */
  CHANNEL_SECRET_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
}
