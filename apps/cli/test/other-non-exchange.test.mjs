import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.mjs';

const ID = '00000000-0000-4000-8000-0000000000b2';
const PARENT = '00000000-0000-4000-8000-0000000000b1';
const REASON = 'Testüberweisung zur Kontoverifizierung, kein Entgelt für eine Leistung';
const FLAGS = [
  '--tax-category', 'non-taxable-outside-exchange', '--tax-subcase', 'other-non-exchange',
  '--tax-rate-status', 'not-applicable', '--tax-rate', 'null', '--tax-amount', '0',
  '--input-tax-deduction', 'not-applicable',
  '--tax-context', JSON.stringify({ reason: REASON }),
  '--posting-kind', 'manual',
];

function row(overrides = {}) {
  return {
    id: ID, type: 'entry', parent_booking_id: PARENT, booking_date: '2026-11-05',
    tax_date: null, effective_tax_date: '2026-11-05',
    coa_id: null, counter_coa_id: null, amount: 1600, tax_amount: 0, currency: 'EUR',
    tax_category: 'non-taxable-outside-exchange', tax_subcase: 'other-non-exchange',
    tax_rate_status: 'not-applicable', tax_rate: null,
    input_tax_deduction: 'not-applicable', input_tax_deduction_percent: null, input_tax_deduction_basis: null,
    input_tax_deduction_reason: null, tax_context: { reason: REASON },
    tax_model_version: 'datev-v1', tax_rule_version: 'datev-v1-2026.1', posting_kind: 'manual',
    document_number: '', foreign_iban: '', notes: '', rationale: '', lifecycle: 'draft', status: 'open',
    reversal_of: null, reversed_by: null,
    ...overrides,
  };
}

test('booking update switches a split to other-non-exchange and confirms the read-back', async (t) => {
  const f = await fixture(t, { handler: () => ({ body: row() }) });
  const result = await f.run(['booking', 'update', '--id', ID, ...FLAGS, '--json']);
  assert.equal(result.code, 0, result.stderr);
  const put = f.requests.find((r) => r.method === 'PUT');
  assert.equal(put.url.pathname, `/v1/bookings/${ID}`);
  assert.deepEqual(put.body, {
    tax_category: 'non-taxable-outside-exchange',
    tax_subcase: 'other-non-exchange',
    tax_rate_status: 'not-applicable',
    tax_rate: null,
    tax_amount_eur: '0',
    input_tax_deduction: 'not-applicable',
    tax_context: { reason: REASON },
    posting_kind: 'manual',
  });
  assert.ok(f.requests.some((r) => r.method === 'GET' && r.url.pathname === `/v1/bookings/${ID}`));
});

test('read-back fails when the server drops the reason', async (t) => {
  const f = await fixture(t, { handler: () => ({ body: row({ tax_context: {} }) }) });
  const result = await f.run(['booking', 'update', '--id', ID, ...FLAGS]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Rücklesung nach Schreiben nicht bestätigt/);
});

test('a missing reason surfaces the 422 code without a retry', async (t) => {
  const f = await fixture(t, {
    handler: () => ({
      status: 422,
      body: { error: 'other_non_exchange_reason_required', code: 'other_non_exchange_reason_required', field: 'tax_context.reason', message: 'Begründung fehlt.' },
    }),
  });
  const flags = [...FLAGS];
  flags[flags.indexOf('--tax-context') + 1] = '{}';
  const result = await f.run(['booking', 'update', '--id', ID, ...flags]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /other_non_exchange_reason_required/);
  assert.equal(f.requests.filter((r) => r.method === 'PUT').length, 1);
});

test('booking help documents the subcase with its required reason', async (t) => {
  const f = await fixture(t);
  const help = await f.run(['booking', 'update', '--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /tax_subcase other-non-exchange/);
  assert.match(help.stdout, /other_non_exchange_reason_required/);
  assert.match(help.stdout, /--tax-subcase other-non-exchange .*--tax-context '\{"reason":"<Begründung>"\}'/);
});
