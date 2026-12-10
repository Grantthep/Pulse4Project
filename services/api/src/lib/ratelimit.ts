import type { Env, RateLimitBinding } from '../env';

export type LimitClass = 'read' | 'write' | 'sensitive';

export interface RateLimiter {
  allow(cls: LimitClass, key: string): Promise<boolean>;
}

/** Uses Workers Rate Limiting bindings when present; otherwise allows (local dev). */
export function bindingRateLimiter(env: Env): RateLimiter {
  const bindings: Record<LimitClass, RateLimitBinding | undefined> = {
    read: env.RL_READ,
    write: env.RL_WRITE,
    sensitive: env.RL_SENSITIVE,
  };
  return {
    async allow(cls, key) {
      const b = bindings[cls];
      if (!b) return true;
      const { success } = await b.limit({ key: `${cls}:${key}` });
      return success;
    },
  };
}

/** Fixed-window in-memory limiter for tests. */
export function memoryRateLimiter(
  limits: Record<LimitClass, number>,
  windowMs = 60_000,
): RateLimiter {
  const hits = new Map<string, { count: number; reset: number }>();
  return {
    async allow(cls, key) {
      const now = Date.now();
      const k = `${cls}:${key}`;
      const entry = hits.get(k);
      if (!entry || entry.reset <= now) {
        hits.set(k, { count: 1, reset: now + windowMs });
        return true;
      }
      entry.count += 1;
      return entry.count <= limits[cls];
    },
  };
}
