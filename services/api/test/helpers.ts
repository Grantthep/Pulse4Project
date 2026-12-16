import { SignJWT } from 'jose';
import postgres from 'postgres';
import { inject } from 'vitest';
import { createApp } from '../src/app';
import { createSupabaseVerifier } from '../src/lib/auth';
import { createDb } from '../src/lib/db';
import { memoryRateLimiter, type LimitClass } from '../src/lib/ratelimit';
import type { Env } from '../src/env';

export const SUPABASE_URL = 'http://supabase.test';
export const JWT_SECRET = 'test-only-secret-that-is-at-least-32-characters';

export const env: Env = {
  SUPABASE_URL,
  SUPABASE_JWT_SECRET: JWT_SECRET,
  ALLOWED_ORIGINS: 'http://localhost:5173',
  APP_ORIGIN: 'http://localhost:5173',
  LOG_LEVEL: 'info',
  CHANNEL_SECRET_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 3))),
  TELEGRAM_WEBHOOK_SECRET: 'tg-webhook-test-secret',
  TELEGRAM_BOT_USERNAME: 'CloudPulseTestBot',
};

export function makeApp(
  opts: { limits?: Partial<Record<LimitClass, number>>; fetch?: typeof fetch } = {},
) {
  const db = createDb(inject('apiDatabaseUrl'), { max: 2 });
  const logs: string[] = [];
  const limiter = memoryRateLimiter({ read: 1000, write: 1000, sensitive: 1000, ...opts.limits });
  const app = createApp({
    getDb: () => ({ db, release: async () => {} }),
    getVerifier: (e) =>
      createSupabaseVerifier({ supabaseUrl: e.SUPABASE_URL, jwtSecret: e.SUPABASE_JWT_SECRET }),
    getRateLimiter: () => limiter,
    logSink: (line) => logs.push(line),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  return { app, db, logs };
}

export function adminSql() {
  return postgres(inject('adminDatabaseUrl'), { max: 1, onnotice: () => {} });
}

export interface TestUser {
  id: string;
  email: string;
  token: string;
}

let counter = 0;
export async function createUser(sql: postgres.Sql, label: string): Promise<TestUser> {
  counter += 1;
  const email = `${label}-${Date.now()}-${counter}@example.com`;
  const [row] = await sql<
    { id: string }[]
  >`insert into auth.users (email) values (${email}) returning id`;
  return { id: row!.id, email, token: await tokenFor(row!.id, email) };
}

export async function tokenFor(
  sub: string,
  email: string,
  overrides: { expiresIn?: string; secret?: string; role?: string; issuer?: string } = {},
): Promise<string> {
  return new SignJWT({ email, role: overrides.role ?? 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setIssuer(overrides.issuer ?? `${SUPABASE_URL}/auth/v1`)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime(overrides.expiresIn ?? '1h')
    .sign(new TextEncoder().encode(overrides.secret ?? JWT_SECRET));
}

type AppT = ReturnType<typeof makeApp>['app'];

export async function call(
  app: AppT,
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(
    path,
    { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) },
    env,
  );
  const text = await res.text();
  let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- test convenience
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

let slugCounter = 0;
export function uniqueSlug(prefix = 'org'): string {
  slugCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${slugCounter}`;
}
