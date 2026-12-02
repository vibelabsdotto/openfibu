import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.mjs';
import { syncPlan } from '../lib/bank-commands.mjs';

const connection = '11111111-1111-4111-8111-111111111111';
const account = '22222222-2222-4222-8222-222222222222';
const operation = '33333333-3333-4333-8333-333333333333';
const run = '44444444-4444-4444-8444-444444444444';
const connected = (extra = {}) => ({ id: connection, name: 'FYRST', status: 'connected', credentials: { stored: true, updated_at: '2026-12-01T10:00:00.000Z' }, accounts: [{ id: account, name: 'Geschäftskonto', can_sync: true, currency: 'EUR', last_sync_at: null }], ...extra });

test('bank sync waits for app approval, commits only new items and never sends a PIN', async (t) => {
  const f = await fixture(t);
  let state = 'running';
  let committed = false;
  const items = () => [
    { id: 'a', status: committed ? 'imported' : 'new', booking_date: '2026-11-30', amount_eur: '10.00', counterparty_name: 'Kunde', review_reason: null },
    { id: 'b', status: 'duplicate', booking_date: '2026-11-29', amount_eur: '5.00', counterparty_name: 'Alt', review_reason: null },
    { id: 'c', status: 'review', booking_date: '2026-11-28', amount_eur: '7.00', counterparty_name: 'Altbestand', review_reason: 'legacy_overlap' },
  ];
  f.setHandler(({ method, url, body }) => {
    const p = url.pathname;
    if (p === '/v1/banking/connections') return { body: { items: [connected()], total: 1 } };
    if (p === `/v1/banking/connections/${connection}/operations`) return { status: 202, body: { id: operation, connection_id: connection, action: 'sync', state: 'running', expires_at: '2026-12-02T12:10:00.000Z' } };
    if (p === `/v1/banking/operations/${operation}`) {
      if (state === 'running') state = 'approval_pending';
      return { body: { id: operation, connection_id: connection, state, expires_at: '2026-12-02T12:10:00.000Z', ...(state === 'approval_pending' ? { challenge: { text: 'Bitte in der App bestätigen.', decoupled: true, retry_after_ms: 1000 } } : { import_id: run }) } };
    }
    if (p === `/v1/banking/operations/${operation}/continue`) { assert.deepEqual(body, {}); state = 'preview_ready'; return { body: { id: operation, connection_id: connection, state: 'running', expires_at: '2026-12-02T12:10:00.000Z' } }; }
    if (p === `/v1/banking/imports/${run}` && method === 'GET') return { body: { id: run, status: committed ? 'committed' : 'preview', version: 1, items: items() } };
    if (p === `/v1/banking/imports/${run}/commit`) { assert.deepEqual(body, { version: 1, transaction_ids: ['a'] }); committed = true; return { body: { id: run, status: 'committed', version: 2, items: items(), payment_matches: [] } }; }
    return { status: 404, body: { error: 'not_found' } };
  });
  const result = await f.run(['bank', 'sync', '--from', '2026-11-01', '--to', '2026-11-30', '--commit', '--json']);
  assert.equal(result.code, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.status, 'imported');
  assert.deepEqual(out.counts, { new: 0, duplicate: 1, skipped: 1, imported: 1 });
  assert.deepEqual(out.skipped.map((s) => [s.id, s.reason]), [['c', 'legacy_overlap']]);
  assert.match(result.stderr, /Freigabe in der Banking-App nötig \(FYRST\)/);
  const start = f.requests.find((r) => r.url.pathname.endsWith('/operations'));
  assert.deepEqual(start.body, { action: 'sync', account_ids: [account], from: '2026-11-01', to: '2026-11-30' });
  for (const r of f.requests) assert.ok(!/"pin"|"user_id"|credentials"\s*:\s*\{\s*"user/.test(r.text), r.url.pathname);
});

test('bank sync reports approval_required with a continue command when the wait budget ends', async (t) => {
  const f = await fixture(t);
  f.setHandler(({ url }) => {
    if (url.pathname === '/v1/banking/connections') return { body: { items: [connected()], total: 1 } };
    return { status: url.pathname.endsWith('/operations') ? 202 : 200, body: { id: operation, connection_id: connection, state: 'approval_pending', expires_at: '2026-12-02T12:10:00.000Z', challenge: { text: 'Bitte bestätigen.', decoupled: true, retry_after_ms: 5000 } } };
  });
  const out = JSON.parse((await f.run(['bank', 'sync', '--wait', '0', '--json'])).stdout);
  assert.equal(out.status, 'approval_required');
  assert.equal(out.next, `openfibu bank continue --id ${operation}`);
  assert.match(out.message, /Freigabe in der Banking-App nötig/);
  assert.equal(f.requests.filter((r) => r.url.pathname.endsWith('/continue')).length, 0);
});

test('bank sync refuses connections without stored credentials before contacting the bank', async (t) => {
  const f = await fixture(t);
  f.setHandler(() => ({ body: { items: [connected({ credentials: { stored: false, updated_at: null } })], total: 1 } }));
  const result = await f.run(['bank', 'sync', '--json']);
  assert.equal(result.code, 1);
  assert.match(JSON.parse(result.stderr).detail, /settings\/banking/);
  assert.equal(f.requests.some((r) => r.method === 'POST'), false);
});

test('default sync window overlaps the last sync and respects the 90-day limit', () => {
  const plan = (last) => syncPlan([connected({ accounts: [{ id: account, can_sync: true, last_sync_at: last }] })], {}, '2026-12-02');
  assert.deepEqual([plan(null).from, plan(null).to], ['2026-11-02', '2026-12-02']);
  assert.equal(plan('2026-11-20T08:00:00Z').from, '2026-11-17');
  assert.equal(plan('2026-01-01T08:00:00Z').from, '2026-09-04');
  assert.throws(() => syncPlan([connected(), connected({ id: '55555555-5555-4555-8555-555555555555' })], {}, '2026-12-02'), /--connection/);
});
