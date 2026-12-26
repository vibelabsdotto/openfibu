import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.mjs';

const key = '11111111-1111-4111-8111-111111111111';

test('appropriation add sends amounts as numbers and lists as JSON, and rejects a German decimal before any request', async (t) => {
  const f = await fixture(t);
  f.setHandler(() => ({ status: 201, body: { id: key } }));
  const base = ['appropriation', 'add', '--year', '2026', '--expected-fingerprint', 'a'.repeat(64), '--idempotency-key', key, '--json'];
  const ok = await f.run([...base, '--distribution', '10000.50', '--reserves', '[{"key":"other","add":100}]', '--credit-to-shares', 'false']);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url.pathname, '/v1/appropriations');
  assert.deepEqual(f.requests[0].body, { year: 2026, reserves: [{ key: 'other', add: 100 }], distribution: 10000.5, credit_to_shares: false, expected_fingerprint: 'a'.repeat(64), idempotency_key: key });
  const bad = await f.run([...base, '--distribution', '10.000,50']);
  assert.notEqual(bad.code, 0);
  assert.equal(f.requests.length, 1);
});
