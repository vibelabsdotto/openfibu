import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.mjs';

test('a deadline is ticked and reopened through the same endpoint', async (t) => {
  const f = await fixture(t);
  for (const command of ['done', 'reopen']) {
    const result = await f.run(['deadline', command, '--key', 'vat_return', '--period', '2026-11', '--json']);
    assert.equal(result.code, 0, result.stderr);
  }
  assert.deepEqual(f.requests.map((request) => [request.method, request.url.pathname, request.body]), [
    ['PUT', '/v1/deadlines/done', { key: 'vat_return', period: '2026-11', done: true }],
    ['PUT', '/v1/deadlines/done', { key: 'vat_return', period: '2026-11', done: false }],
  ]);
});

test('tax forecast sends a loss as a negative amount and says when the legal form is missing', async (t) => {
  const f = await fixture(t, { handler: () => ({ body: { year: 2026, profile: false, forecast: null } }) });
  const result = await f.run(['tax', 'forecast', '--year', '2026', '--expected-profit', '-500.50']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Es fehlt das Unternehmensprofil/);
  assert.equal(f.requests[0].url.search, '?year=2026&expected_profit=-500.50');
});
