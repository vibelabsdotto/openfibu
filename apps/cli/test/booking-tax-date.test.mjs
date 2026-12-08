import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.mjs';

const ID = '00000000-0000-4000-8000-0000000000a1';
const RC_FLAGS = [
  '--type', 'entry', '--date', '2026-12-02', '--amount', '100.00',
  '--tax-category', 'rc-incoming-eu-service', '--tax-subcase', 'null',
  '--tax-rate-status', 'known', '--tax-rate', '19', '--input-tax-deduction', 'deductible',
  '--tax-context', '{"legal_basis":"§ 13b Abs. 1 UStG","supplier_country":"IE","tax_country":"DE","reporting_scheme":"ustva"}',
  '--posting-kind', 'manual',
];

function row(overrides = {}) {
  return {
    id: ID, type: 'entry', parent_booking_id: null, booking_date: '2026-12-02',
    tax_date: '2026-11-30', effective_tax_date: '2026-11-30',
    coa_id: null, counter_coa_id: null, amount: 1000000, tax_amount: 190000, currency: 'EUR',
    tax_category: 'rc-incoming-eu-service', tax_subcase: null, tax_rate_status: 'known', tax_rate: 19,
    input_tax_deduction: 'deductible', input_tax_deduction_percent: null, input_tax_deduction_basis: null,
    input_tax_deduction_reason: null,
    tax_context: { legal_basis: '§ 13b Abs. 1 UStG', supplier_country: 'IE', tax_country: 'DE', reporting_scheme: 'ustva' },
    tax_model_version: 'datev-v1', tax_rule_version: 'datev-v1-2026.1', posting_kind: 'manual',
    document_number: '', foreign_iban: '', notes: '', rationale: '', lifecycle: 'draft', status: 'open',
    reversal_of: null, reversed_by: null,
    ...overrides,
  };
}

test('booking add sends --tax-date and confirms the stored tax_date on read-back', async (t) => {
  const f = await fixture(t, { handler: () => ({ status: 200, body: row() }) });
  const result = await f.run(['booking', 'add', ...RC_FLAGS, '--tax-date', '2026-11-30', '--json']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(f.requests.find((r) => r.method === 'POST').body.tax_date, '2026-11-30');
});

test('read-back fails when the server does not store the requested tax_date', async (t) => {
  // A server that consistently stores and returns no tax date.
  const f = await fixture(t, { handler: () => ({ body: row({ tax_date: null, effective_tax_date: '2026-12-02' }) }) });
  const result = await f.run(['booking', 'add', ...RC_FLAGS, '--tax-date', '2026-11-30']);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Rücklesung nach Schreiben nicht bestätigt: Steuerdatum tax_date weicht vom Auftrag ab/);
});

test('booking add without --tax-date surfaces the 422 code and does not retry', async (t) => {
  const f = await fixture(t, {
    handler: () => ({
      status: 422,
      body: { error: 'reverse_charge_tax_date_required', code: 'reverse_charge_tax_date_required', field: 'tax_date', message: 'Reverse Charge benötigt ein ausdrücklich bestimmtes Steuerdatum.' },
    }),
  });
  const result = await f.run(['booking', 'add', ...RC_FLAGS]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /reverse_charge_tax_date_required/);
  assert.equal(f.requests.filter((r) => r.method === 'POST').length, 1);
  assert.equal(f.requests.filter((r) => r.method === 'GET').length, 0);
});

test('booking show marks a missing tax date as not stored', async (t) => {
  const f = await fixture(t, { handler: () => ({ body: row({ tax_date: null, effective_tax_date: '2026-12-02' }) }) });
  const missing = await f.run(['booking', 'show', ID]);
  assert.equal(missing.code, 0, missing.stderr);
  assert.match(missing.stdout, /Steuer: nicht gespeichert, wirksam 2026-12-02 = Buchungsdatum/);
  f.setHandler(() => ({ body: row() }));
  const stored = await f.run(['booking', 'show', ID]);
  assert.match(stored.stdout, /Steuer: 2026-11-30\)/);
});

test('help for booking add, update and entry add names --tax-date for reverse charge', async (t) => {
  const f = await fixture(t);
  const help = await f.run(['booking', '--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /booking add .*\n.*--tax-date <iso>/);
  assert.match(help.stdout, /booking update --id <id> .*--tax-date <iso>/);
  assert.match(help.stdout, /booking entry add .*--tax-date <iso>/);
  assert.match(help.stdout, /reverse_charge_tax_date_required/);
  assert.match(help.stdout, /effective_tax_date/);
});
