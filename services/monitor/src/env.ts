export interface Env {
  DATABASE_URL?: string;
  HYPERDRIVE?: { connectionString: string };
  SHARD?: string;
  MAX_CHECKS?: string;
  CONCURRENCY?: string;
  LOG_LEVEL?: string;
}
