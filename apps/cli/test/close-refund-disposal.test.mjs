import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './helpers.mjs';

const ID = 'ABCDEF01-2345-4678-9ABC-DEF012345678';
const DOC = '11111111-2222-4333-8444-555555555555';
const OTHER = '22222222-3333-4444-8555-666666666666';
const opts = (values) => Object.entries(values).flatMap(([key, value]) => [`--${key}`, typeof value === 'string' ? value : JSON.stringify(value)]);
const credit = { 'issue-date': '2026-09-01', 'legal-ground': 'agreed_repayment', reason: ' Vereinbarung unverändert ', 'document-id': DOC, 'vat-pending-account-id': OTHER };
const refund = { 'source-payment-id': ID, kind: 'consideration', 'correction-id': OTHER, amount: '001.234,5678', 'refunded-at': '2026-09-02', 'bank-account-id': OTHER, 'document-id': DOC, reference: ' BANK / 0001 ', reason: ' Teilrückzahlung ', 'idempotency-key': ID, 'booking-id': DOC };
const disposal = { 'disposed-at': '2026-09-01', kind: 'scrapping', reason: ' Defekt, verschrottet ', 'document-id': DOC, 'residual-coa-id': OTHER };
const event = { type: 'approved_preparation', 'document-id': DOC, reference: ' Review 0001 ', note: ' Geprüfte Vorbereitung ' };
const call = (command, values = {}, id = ID) => [...command.split(' '), ...(id ? [id] : []), ...opts(values), '--json'];

async function success(f, args, method, pathname, body) {
  const r = await f.run(args);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  const sent = f.requests.at(-1);
  assert.equal(sent.method, method);
  assert.equal(sent.url.pathname, pathname);
  assert.equal(sent.headers.authorization, `Bearer ${f.token}`);
  assert.deepEqual(sent.body, body);
  if (body !== undefined) assert.equal(sent.text, JSON.stringify(body));
  return r;
}
async function invalid(f, args) {
  const before = f.requests.length;
  const r = await f.run(args);
  assert.equal(r.code, 1, r.stdout);
  assert.equal(r.stdout, '');
  assert.equal(JSON.parse(r.stderr).error, 'usage_error', r.stderr);
  assert.equal(f.requests.length, before, r.stderr);
}

test('closing packages preserve decisions, minor units, versions, blockers and raw list envelopes', async (t) => {
  const response = { data: [{ id: ID, snapshot: { completed_hgb: false, submission_ready: false, blocking_issues: [{ code: 'opening_missing', action: 'Original belegen' }] } }], total: 31, page: 2, limit: 10 };
  const f = await fixture(t, { handler: () => ({ body: response }) });
  const listed = await success(f, call('closings', { page: '2', limit: '10', year: '2025' }, null), 'GET', '/v1/closings');
  assert.deepEqual(Object.fromEntries(f.requests.at(-1).url.searchParams), { page: '2', limit: '10', year: '2025' });
  assert.deepEqual(JSON.parse(listed.stdout), response);
  const decisions = [{ kind: 'result', document_id: DOC, note: ' Verlustvortrag prüfen ', amount: -1200001 }, { kind: 'notes', document_id: OTHER, note: 'Original archiviert' }];
  for (const name of ['closing add', 'closing package']) {
    const r = await success(f, call(name, { year: '2025', reason: '  Korrektur  ', 'replaces-id': ID, decisions }, null), 'POST', '/v1/closings', { year: 2025, reason: '  Korrektur  ', replaces_id: ID, decisions });
    assert.deepEqual(JSON.parse(r.stdout), response);
  }
  await success(f, call('closing add', { year: '2025', reason: 'Erste Vorbereitung' }, null), 'POST', '/v1/closings', { year: 2025, reason: 'Erste Vorbereitung', decisions: [] });
  for (const name of ['closing show', 'closing get']) await success(f, call(name), 'GET', `/v1/closings/${ID}`);
  for (const type of ['approved_preparation', 'rejected']) await success(f, call('closing event add', { ...event, type }), 'POST', `/v1/closings/${ID}/events`, { type, document_id: DOC, reference: event.reference, note: event.note });
});

test('closecalc reads actual calculators without creating, approving, locking or inventing a close', async (t) => {
  const f = await fixture(t, { handler: (r) => ({ body: { calculator: r.url.pathname, query: Object.fromEntries(r.url.searchParams), marker: 'raw-result' } }) });
  const r = await f.run(['closecalc', '--year', '2025', '--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.deepEqual(f.requests.map((r) => [r.method, r.url.pathname, Object.fromEntries(r.url.searchParams)]), [
    ['GET', '/v1/reports/trial-balance', { 'as-of': '2024-12-31' }],
    ['GET', '/v1/reports/trial-balance', { 'as-of': '2025-12-31' }],
    ['GET', '/v1/reports/balance-sheet', { 'as-of': '2025-12-31' }],
    ['GET', '/v1/reports/income-statement', { from: '2025-01-01', to: '2025-12-31' }],
    ['GET', '/v1/reports/statutory-reserve', { year: '2025' }],
    ['GET', '/v1/reports/asset-register', { year: '2025' }],
  ]);
  const data = JSON.parse(r.stdout);
  assert.equal(data.artifact_type, 'annual-close-calculator-collection');
  assert.equal(data.atomic_snapshot, false);
  assert.equal(data.completed_hgb, false);
  assert.equal(data.submission_ready, false);
  assert.deepEqual(Object.keys(data.reports), ['opening_trial_balance', 'trial_balance', 'balance_sheet', 'income_statement', 'reserve', 'asset_register']);
  for (const report of Object.values(data.reports)) assert.equal(report.marker, 'raw-result');
  f.setHandler(() => ({ status: 409, body: { error: 'unclassified_accounts' } }));
  const failed = await f.run(['closecalc', '--year', '2025', '--json']);
  assert.equal(failed.code, 1);
  assert.equal(failed.stdout, '');
  assert.equal(JSON.parse(failed.stderr).error, 'unclassified_accounts');
});

test('closing original saves only verified frozen bytes, never JSON or corrupt bytes', async (t) => {
  const bytes = Buffer.from('%PDF-1.7\nimmutable\x00\xff', 'latin1');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const f = await fixture(t, { handler: () => ({ bytes, type: 'application/octet-stream', headers: { 'X-Content-SHA256': digest } }) });
  const out = path.join(f.cwd, 'frozen.pdf');
  const configBefore = await readFile(path.join(f.configDir, 'instances.json'));
  const r = await success(f, call('closing original', { 'document-id': DOC, out }), 'GET', `/v1/closings/${ID}/documents/${DOC}`);
  assert.equal(JSON.parse(r.stdout).bytes, bytes.length);
  assert.deepEqual(await readFile(out), bytes);
  assert.equal((await stat(out)).mode & 0o777, 0o600);
  for (const reply of [
    { bytes, headers: { 'X-Content-SHA256': '0'.repeat(64) } },
    { body: { ok: true } },
    { status: 404, body: { error: 'not_found' } },
    { status: 403, body: { error: 'insufficient_scope' } },
  ]) {
    f.setHandler(() => reply);
    const failed = await f.run(call('closing original', { 'document-id': DOC, out }));
    assert.equal(failed.code, 1);
    assert.equal(failed.stdout, '');
    assert.deepEqual(await readFile(out), bytes);
  }
  assert.deepEqual(await readFile(path.join(f.configDir, 'instances.json')), configBefore);
  assert.deepEqual(await readdir(f.cwd), ['frozen.pdf']);
});

test('evidenced correction and actual refunds serialize literal source/evidence IDs, decimals and dates', async (t) => {
  const response = { refunds: [], refunded_sum: 0, refunded_sum_eur: '0.00', credit_outstanding: 1190000, credit_outstanding_eur: '119.00', paid_sum: 1190000 };
  const f = await fixture(t, { handler: () => ({ body: response }) });
  await success(f, call('invoice correction add', credit), 'POST', `/v1/invoices/${ID}/correction`, { issue_date: credit['issue-date'], legal_ground: credit['legal-ground'], reason: credit.reason, document_id: DOC, vat_pending_account_id: OTHER });
  const r = await success(f, call('invoice refund add', refund), 'POST', `/v1/invoices/${ID}/refunds`, { source_payment_id: ID, kind: 'consideration', correction_id: OTHER, amount_eur: refund.amount, refunded_at: refund['refunded-at'], bank_account_id: OTHER, document_id: DOC, reference: refund.reference, reason: refund.reason, idempotency_key: ID, booking_id: DOC });
  assert.deepEqual(JSON.parse(r.stdout), response);
  const overpayment = { ...refund, kind: 'overpayment', amount: '0.0001' };
  delete overpayment['correction-id'];
  delete overpayment['booking-id'];
  await success(f, call('invoice refund add', overpayment), 'POST', `/v1/invoices/${ID}/refunds`, { source_payment_id: ID, kind: 'overpayment', amount_eur: '0.0001', refunded_at: refund['refunded-at'], bank_account_id: OTHER, document_id: DOC, reference: refund.reference, reason: refund.reason, idempotency_key: ID });
  const listed = await success(f, call('invoice refunds'), 'GET', `/v1/invoices/${ID}/refunds`);
  assert.deepEqual(JSON.parse(listed.stdout), response);
});

test('payment forwards explicit bank account and imported source without inventing document DTO fields', async (t) => {
  const f = await fixture(t);
  await success(f, call('invoice payment add', { amount: '19,9900', 'paid-at': '2026-09-01', 'bank-account-id': OTHER, 'booking-id': DOC }), 'POST', `/v1/invoices/${ID}/payments`, { amount_eur: '19,9900', booking_id: DOC, bank_account_id: OTHER, paid_at: '2026-09-01' });
  await invalid(f, call('invoice payment add', { amount: '19', 'document-id': DOC }));
});

test('payment rejects malformed supplied dates and decimals before HTTP', async (t) => {
  const f = await fixture(t);
  for (const amount of ['NaN', '1e2', '12.34,56', '-19.99', '0', '900719925475']) await invalid(f, call('invoice payment add', { amount, 'paid-at': '2026-09-01' }));
  for (const date of ['2026-02-29', '2026-9-01', '2026-09-01T00:00:00Z']) await invalid(f, call('invoice payment add', { amount: '19.99', 'paid-at': date }));
});

test('closing approval exposes actionable producer blockers without uncontracted storage fields', async (t) => {
  const blockers = [{ code: 'source_evidence_missing', action: 'Original archivieren', ids: [DOC] }];
  const f = await fixture(t, { handler: () => ({ status: 409, body: { error: 'closing_blocked', blocking_issues: blockers, path: '/private/storage/original.pdf', token_hash: 'not-public' } }) });
  const r = await f.run(call('closing event add', event));
  assert.equal(r.code, 1);
  assert.equal(r.stdout, '');
  assert.deepEqual(JSON.parse(r.stderr).blocking_issues, blockers);
  assert.equal(r.stderr.includes('/private/storage'), false);
  assert.equal(r.stderr.includes('token_hash'), false);
});

test('dated disposal sends only evidence and explicit residual classification, sale never resends proceeds', async (t) => {
  const f = await fixture(t);
  await success(f, call('asset dispose', disposal), 'POST', `/v1/assets/${ID}/disposal`, { disposed_at: disposal['disposed-at'], kind: 'scrapping', reason: disposal.reason, document_id: DOC, residual_coa_id: OTHER });
  await success(f, call('asset dispose', { ...disposal, kind: 'invoiced-sale', 'sale-invoice-id': ID, 'sale-revenue-booking-id': DOC }), 'POST', `/v1/assets/${ID}/disposal`, { disposed_at: disposal['disposed-at'], kind: 'invoiced-sale', reason: disposal.reason, document_id: DOC, residual_coa_id: OTHER, sale_invoice_id: ID, sale_revenue_booking_id: DOC });
});

test('new writes reject invalid, missing, invented or ambiguous facts before HTTP', async (t) => {
  const f = await fixture(t);
  for (const [command, values] of [['invoice correction add', credit], ['invoice refund add', refund], ['asset dispose', disposal], ['closing event add', event]]) {
    for (const id of ['short-id', ` ${ID}`, ID.replaceAll('-', ''), `${ID}/other`, `${ID}?tenant=other`]) await invalid(f, call(command, values, id));
    await invalid(f, call(command, { ...values, 'document-id': ` ${DOC}` }));
    await invalid(f, call(command, { ...values, 'tax-date': '2026-01-01' }));
    const missing = { ...values }; delete missing['document-id'];
    await invalid(f, call(command, missing));
  }
  for (const amount of ['NaN', 'Infinity', '1e3', '1,234.56', '12.34,56', '0', '-1', '0.00001', '900719925475', ' 1.00', '1.00 ']) await invalid(f, call('invoice refund add', { ...refund, amount }));
  for (const date of ['2025-02-29', '2026-09-31', '2026-9-01', '2026-09-01T00:00:00Z', ' 2026-09-01', '0000-01-01']) {
    await invalid(f, call('invoice refund add', { ...refund, 'refunded-at': date }));
    await invalid(f, call('invoice correction add', { ...credit, 'issue-date': date }));
    await invalid(f, call('asset dispose', { ...disposal, 'disposed-at': date }));
  }
  await invalid(f, call('invoice refund add', { ...refund, kind: 'overpayment' }));
  const noCorrection = { ...refund }; delete noCorrection['correction-id'];
  await invalid(f, call('invoice refund add', noCorrection));
  await invalid(f, call('invoice correction add', { ...credit, 'legal-ground': 'bad_debt' }));
  await invalid(f, call('asset dispose', { ...disposal, kind: 'private-withdrawal' }));
  await invalid(f, call('asset dispose', { ...disposal, kind: 'invoiced-sale' }));
  await invalid(f, call('asset dispose', { ...disposal, 'sale-invoice-id': ID }));
  for (const extra of [{ year: '2026' }, { 'disposal-year': '2026' }, { note: 'Abgang' }, { 'proceeds-eur': '119' }, { amount: '119' }]) await invalid(f, call('asset dispose', { ...disposal, ...extra }));
  await invalid(f, call('asset update', { 'disposal-year': '2026' }));
  for (const year of ['1899', '9999', '2e3', '2025.0', '2025-01', ' 2025']) {
    await invalid(f, call('closing add', { year, reason: 'review' }, null));
    await invalid(f, call('closecalc', { year }, null));
  }
  for (const decisions of [[{ kind: 'opening', document_id: DOC, note: 'x', amount: '100.00' }], [{ kind: 'result', document_id: DOC, note: 'x', amount: 1.1 }], [{ kind: 'result', document_id: DOC, note: 'x', amount: 9007199254740992 }], [{ kind: 'notes', document_id: DOC, note: 'x', approved: true }], [{ kind: 'notes', document_id: DOC, note: 'x' }, { kind: 'notes', document_id: DOC, note: 'y' }]]) await invalid(f, call('closing package', { year: '2025', reason: 'review', decisions }, null));
  await invalid(f, call('closing event add', { ...event, type: 'completed_hgb' }));
  await invalid(f, call('closing event add', { ...event, note: '   ' }));
  await invalid(f, call('closings', { sort: 'year' }, null));
  await invalid(f, call('closing original', { 'document-id': DOC }));
});

test('financial help explains preparation, evidence and unsupported cases without HTTP', async (t) => {
  const f = await fixture(t, { auth: false });
  for (const [group, terms] of [['closing', ['Minor Units', 'kein fertiger HGB-Abschluss', 'approved_preparation']], ['closecalc', ['nicht atomar', 'keine Paketfreigabe']], ['invoice', ['agreed_repayment', 'source-payment-id', 'keine automatische Rückzahlung']], ['asset', ['disposed-at', 'scrapping', 'invoiced-sale', 'Abgangsjahr']]]) {
    const r = await f.run([group, '--help', '--json']);
    assert.equal(r.code, 0, r.stderr);
    const help = JSON.parse(r.stdout).help;
    for (const term of terms) assert.ok(help.includes(term), `${group}: ${term}`);
  }
  assert.equal(f.requests.length, 0);
});

test('producer denials remain nonzero, redact secrets and never grant scopes or retry financial writes', async (t) => {
  const f = await fixture(t);
  const before = await readFile(path.join(f.configDir, 'instances.json'));
  for (const [status, error] of [[401, 'unauthorized'], [403, 'owner_required'], [403, 'insufficient_scope'], [404, 'not_found'], [409, 'closing_stale'], [409, 'refund_idempotency_conflict'], [409, 'asset_disposal_special_case_unsupported'], [400, 'refund_amount_exceeded'], [500, `failed ${f.token}`]]) {
    f.setHandler(() => ({ status, body: { error } }));
    for (const args of [call('invoice refund add', refund), call('invoice correction add', credit), call('asset dispose', disposal), call('closing event add', event)]) {
      const count = f.requests.length;
      const r = await f.run(args);
      assert.equal(r.code, 1);
      assert.equal(r.stdout, '');
      assert.equal(JSON.parse(r.stderr).status, status);
      assert.equal(r.stderr.includes(f.token), false);
      assert.equal(f.requests.length, count + 1);
      assert.equal(f.requests.at(-1).headers.authorization, `Bearer ${f.token}`);
      assert.equal(Object.hasOwn(f.requests.at(-1).body, 'scopes'), false);
    }
  }
  assert.deepEqual(await readFile(path.join(f.configDir, 'instances.json')), before);
  assert.deepEqual(await readdir(f.cwd), []);
});
