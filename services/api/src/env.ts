export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  SUPABASE_URL: string;
  /** Only for local Supabase (HS256). Production verifies tokens with the project's JWKS. */
  SUPABASE_JWT_SECRET?: string;
  /** Direct connection string (local development and tests). */
  DATABASE_URL?: string;
  HYPERDRIVE?: { connectionString: string };
  ALLOWED_ORIGINS: string;
  APP_ORIGIN: string;
  LOG_LEVEL?: string;
  RL_READ?: RateLimitBinding;
  RL_WRITE?: RateLimitBinding;
  RL_SENSITIVE?: RateLimitBinding;
}
