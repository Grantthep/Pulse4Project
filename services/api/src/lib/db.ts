import postgres from 'postgres';
import type { Env } from '../env';

export type Tx = postgres.TransactionSql;

export interface Claims {
  sub: string;
  email?: string;
  role?: string;
  [k: string]: unknown;
}

/**
 * Database access. Every user-scoped query runs in a transaction that sets the request's JWT
 * claims and switches to the `authenticated` role, so Postgres RLS applies even if a query
 * forgets an org filter (docs/ARCHITECTURE.md §3.2).
 */
export interface Db {
  asUser<T>(claims: Claims, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Runs as the anon role (only public endpoints such as heartbeat pings). */
  asAnon<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function createDb(connectionString: string, opts: { max?: number } = {}): Db {
  const sql = postgres(connectionString, {
    max: opts.max ?? 3,
    idle_timeout: 5,
    connect_timeout: 5,
    fetch_types: false,
    prepare: true,
    onnotice: () => {},
  });
  return {
    async asUser(claims, fn) {
      return (await sql.begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
        await tx.unsafe('set local role authenticated');
        return fn(tx);
      })) as Awaited<ReturnType<typeof fn>>;
    },
    async asAnon(fn) {
      return (await sql.begin(async (tx) => {
        await tx.unsafe('set local role anon');
        return fn(tx);
      })) as Awaited<ReturnType<typeof fn>>;
    },
    async ping() {
      await sql`select 1`;
    },
    async close() {
      await sql.end({ timeout: 2 });
    },
  };
}

/** Hyperdrive in production, DATABASE_URL in local development and tests. */
export function connectionStringFromEnv(env: Env): string {
  const cs = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!cs) throw new Error('No database configured: set the HYPERDRIVE binding or DATABASE_URL');
  return cs;
}
