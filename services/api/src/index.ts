import { createApp } from './app';
import { createSupabaseVerifier } from './lib/auth';
import { connectionStringFromEnv, createDb } from './lib/db';
import { bindingRateLimiter } from './lib/ratelimit';

const app = createApp({
  // A fresh client per request: Workers cannot share sockets across requests. With Hyperdrive
  // the pooling happens in front of Postgres, so this stays cheap.
  getDb: (env) => {
    const db = createDb(connectionStringFromEnv(env));
    return { db, release: () => db.close() };
  },
  getVerifier: (env) =>
    createSupabaseVerifier({ supabaseUrl: env.SUPABASE_URL, jwtSecret: env.SUPABASE_JWT_SECRET }),
  getRateLimiter: (env) => bindingRateLimiter(env),
});

export default app;
