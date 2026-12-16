import { afterAll, describe, expect, it } from 'vitest';
import { call, makeApp } from './helpers';

/** Regression tests for findings in docs/SECURITY_REVIEW.md. */
const { app, db } = makeApp({ limits: { read: 5 } });
afterAll(async () => {
  await db.close();
});

describe('F-1: API key guessing is rate limited per IP before the database lookup', () => {
  it('returns 401 for bad keys, then 429', async () => {
    const bad = `ApiKey cpk_abcdefgh_${'x'.repeat(43)}`;
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const res = await call(app, 'GET', '/v1/me', {
        headers: { authorization: bad, 'cf-connecting-ip': '203.0.113.9' },
      });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses.slice(5)).toEqual([429, 429]);
    const other = await call(app, 'GET', '/v1/me', {
      headers: { authorization: bad, 'cf-connecting-ip': '203.0.113.10' },
    });
    expect(other.status).toBe(401);
  });
});

describe('F-2: tokens signed with an unexpected algorithm are refused', () => {
  it('rejects an unsigned (alg none) token', async () => {
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const token = `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ sub: '00000000-0000-0000-0000-000000000001', role: 'authenticated', aud: 'authenticated', exp: 9999999999 })}.`;
    const res = await call(app, 'GET', '/v1/me', { token });
    expect(res.status).toBe(401);
  });
});
