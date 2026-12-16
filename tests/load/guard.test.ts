import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertLocal, percentile } from './run.ts';

test('load tests refuse any host but this machine', () => {
  for (const ok of ['http://127.0.0.1:8791/x', 'http://localhost:8787', 'http://[::1]:8787'])
    assert.doesNotThrow(() => assertLocal(ok));
  for (const bad of [
    'https://cloudpulse-api.example.workers.dev/healthz',
    'https://api.cloudpulse.net',
    'http://10.0.0.5:8787',
    'http://localhost.evil.example',
  ])
    assert.throws(() => assertLocal(bad), /Refusing/);
});

test('percentile uses the nearest-rank method', () => {
  const xs = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(xs, 50), 50);
  assert.equal(percentile(xs, 95), 95);
  assert.equal(percentile(xs, 99), 99);
  assert.ok(Number.isNaN(percentile([], 50)));
});
