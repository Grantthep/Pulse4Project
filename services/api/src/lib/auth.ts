import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import type { Claims } from './db';
import { AppError } from './problem';

export interface TokenVerifier {
  verify(token: string): Promise<Claims>;
}

const jwksCache = new Map<string, JWTVerifyGetKey>();

/**
 * Verifies Supabase access tokens. Uses the project's JWKS (asymmetric signing keys) unless a
 * shared secret is configured, which is only the case for the local Supabase CLI stack.
 */
export function createSupabaseVerifier(opts: {
  supabaseUrl: string;
  jwtSecret?: string;
}): TokenVerifier {
  const issuer = `${opts.supabaseUrl.replace(/\/$/, '')}/auth/v1`;
  let key: Uint8Array | JWTVerifyGetKey;
  if (opts.jwtSecret) {
    key = new TextEncoder().encode(opts.jwtSecret);
  } else {
    const url = `${issuer}/.well-known/jwks.json`;
    let jwks = jwksCache.get(url);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(url), { cooldownDuration: 60_000, cacheMaxAge: 600_000 });
      jwksCache.set(url, jwks);
    }
    key = jwks;
  }
  return {
    async verify(token) {
      let payload: JWTPayload;
      try {
        const result =
          key instanceof Uint8Array
            ? await jwtVerify(token, key, {
                issuer,
                audience: 'authenticated',
                algorithms: ['HS256'],
              })
            : await jwtVerify(token, key, {
                issuer,
                audience: 'authenticated',
                // Supabase asymmetric signing keys (security review F-2: pin algorithms).
                algorithms: ['ES256', 'RS256'],
              });
        payload = result.payload;
      } catch {
        throw new AppError('UNAUTHENTICATED', 'Invalid or expired access token.');
      }
      if (typeof payload.sub !== 'string' || payload.role !== 'authenticated') {
        throw new AppError('UNAUTHENTICATED', 'Invalid access token.');
      }
      return payload as Claims;
    },
  };
}
