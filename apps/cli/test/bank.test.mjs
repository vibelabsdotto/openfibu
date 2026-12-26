import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.mjs';

const operation = '33333333-3333-4333-8333-333333333333';
const first = '22222222-2222-4222-8222-222222222222';
const account = (extra = {}) => ({
  id: first, name: 'Geschäftskonto', iban: 'DE02120300000000202051', state: 'done', from: '2026-11-27', to: '2026-12-02', gap: null,
  new: 2, duplicate: 1, review: 0, balance_eur: '100.00', balance_as_of: '2026-12-02T10:00:00.000Z', difference_eur: '0.00', operation: null, error: null, ...extra,
});
const sync = (state, accounts, extra = {}) => ({ id: '11111111-1111-4111-8111-111111111111', state, preview: false, started_at: '2026-12-02T10:00:00.000Z', accounts, ...extra });
const approval = { id: operation, state: 'approval_pending', expires_at: '2026-12-02T12:10:00.000Z', challenge: { text: 'Bitte in der App bestätigen.', decoupled: true, retry_after_ms: 1000 } };
const manual = account({ id: '55555555-5555-4555-8555-555555555555', name: 'Sparkonto', state: 'manual', new: 0, duplicate: 0, balance_eur: null, balance_as_of: null, difference_eur: null });

test('bank sync fetches every account, waits for the approval and reports one shape per account', async (t) => {
  const f = await fixture(t);
  let reads = 0;
  f.setHandler(({ method }) => {
    if (method === 'POST') return { status: 202, body: sync('running', [account({ state: 'running', new: 0 }), account({ name: 'Zweites' }), manual]) };
    reads++;
    return { body: reads === 1 ? sync('waiting', [account({ state: 'waiting', new: 0, operation: approval }), account({ name: 'Zweites' }), manual]) : sync('completed', [account(), account({ name: 'Zweites' }), manual]) };
  });
  const result = await f.run(['bank', 'sync', '--commit', '--json']);
  assert.equal(result.code, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.deepEqual([out.status, out.new, out.duplicate, out.review], ['completed', 4, 2, 0]);
  assert.deepEqual(Object.keys(out.accounts[0]), Object.keys(out.accounts[2]));
  assert.match(result.stderr, /Freigabe in der Banking-App nötig \(Geschäftskonto\)/);
  assert.deepEqual(f.requests.filter((r) => r.method === 'POST').map((r) => [r.url.pathname, r.body]), [['/v1/banking/sync', {}]]);
});

test('bank sync says with status and exit code when an account waits or is missing', async (t) => {
  const f = await fixture(t);
  f.setHandler(() => ({ body: sync('waiting', [account({ state: 'waiting', new: 0, operation: approval }), account({ name: 'Zweites' })]) }));
  const waits = await f.run(['bank', 'sync', '--account', first, '--from', '2026-11-01', '--preview', '--wait', '0', '--json']);
  assert.equal(waits.code, 2);
  assert.deepEqual([JSON.parse(waits.stdout).status, JSON.parse(waits.stdout).new], ['approval_required', 2]);
  assert.deepEqual(f.requests[0].body, { from: '2026-11-01', account_ids: [first], preview: true });
  f.setHandler(() => ({ body: sync('incomplete', [account(), account({ name: 'Zweites', state: 'failed', new: 0, error: { code: 'vivid_key_invalid', message: 'Der Schlüssel gilt nicht mehr.' } })]) }));
  const missing = await f.run(['bank', 'sync']);
  assert.equal(missing.code, 2);
  assert.match(missing.stdout, /incomplete: Nicht abgerufen: Zweites\.\n {2}Geschäftskonto: fertig, 2 neu.*\n {2}Zweites: nicht abgerufen.*\n {4}Der Schlüssel gilt nicht mehr\./);
});

test('bank continue sends the chosen method to the only bank that waits', async (t) => {
  const f = await fixture(t);
  let chosen;
  f.setHandler(({ method, body }) => {
    if (method === 'POST') { chosen = body; return { body: { id: operation, state: 'running' } }; }
    return { body: chosen ? sync('completed', [account()]) : sync('waiting', [account({ state: 'waiting', operation: { id: operation, state: 'select_tan_method', tan_methods: [{ id: 920, name: 'App', decoupled: true }] } })]) };
  });
  const asks = await f.run(['bank', 'continue', '--json']);
  assert.equal(asks.code, 2);
  assert.equal(JSON.parse(asks.stdout).status, 'action_required');
  const done = await f.run(['bank', 'continue', '--tan-method', '920', '--json']);
  assert.equal(done.code, 0, done.stderr);
  assert.deepEqual(chosen, { tan_method_id: 920 });
  assert.equal(f.requests.find((r) => r.method === 'POST').url.pathname, `/v1/banking/operations/${operation}/continue`);
});

test('the former bank vivid says where Vivid is now', async (t) => {
  const f = await fixture(t);
  const result = await f.run(['bank', 'vivid', '--json']);
  assert.notEqual(result.code, 0);
  assert.match(result.stdout + result.stderr, /bank sync/);
  assert.equal(f.requests.length, 0);
});
