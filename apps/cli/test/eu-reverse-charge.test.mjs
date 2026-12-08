import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.mjs';

const ID = '00000000-0000-4000-8000-000000000042';

test('invoice finalize sends the explicit EU reverse-charge choice for ZUGFeRD and PDF', async (t) => {
  const f = await fixture(t);
  for (const format of ['zugferd', 'pdf']) {
    const result = await f.run(['invoice', 'finalize', ID, '--format', format, '--business-case', 'eu-reverse-charge', '--json']);
    assert.equal(result.code, 0, result.stderr);
  }
  const writes = f.requests.filter((request) => request.method === 'POST');
  assert.deepEqual(writes.map((request) => [request.url.pathname, request.body]), [
    [`/v1/invoices/${ID}/finalize`, { format: 'zugferd', business_case: 'eu-reverse-charge' }],
    [`/v1/invoices/${ID}/finalize`, { format: 'pdf', business_case: 'eu-reverse-charge' }],
  ]);
});

test('invoice finalize rejects reverse-charge combinations locally without a request', async (t) => {
  const f = await fixture(t);
  for (const extra of [['--format', 'xrechnung'], ['--format', 'pdf', '--recipient-consent', 'true'], ['--format', 'zugferd', '--force']]) {
    const result = await f.run(['invoice', 'finalize', ID, '--business-case', 'eu-reverse-charge', ...extra, '--json']);
    assert.notEqual(result.code, 0, extra.join(' '));
  }
  assert.equal(f.requests.filter((request) => request.method === 'POST').length, 0);
  const help = await f.run(['invoice', 'finalize', '--help']);
  assert.match(help.stdout, /--business-case eu-reverse-charge/);
  assert.match(help.stdout, /Steuerschuldnerschaft des Leistungsempfängers/);
});

test('zm preview reads the quarter from the ZM endpoint', async (t) => {
  const f = await fixture(t, { handler: () => ({ body: { report: 'zm', lines: [] } }) });
  const result = await f.run(['zm', 'preview', '--period', '2026-Q4', '--json']);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(f.requests.map((request) => [request.method, request.url.pathname, request.url.searchParams.get('period')]), [['GET', '/v1/zm/preview', '2026-Q4']]);
});
