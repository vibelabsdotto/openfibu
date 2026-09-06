import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { COMMAND_FLAGS } from '../lib/commands.mjs';
import { fixture } from './helpers.mjs';

function json(result, code = 0) {
  assert.equal(result.code, code, result.stderr || result.stdout);
  return JSON.parse(code ? result.stderr : result.stdout);
}

test('all registered command paths reject unknown flags before HTTP', async (t) => {
  const f = await fixture(t);
  for (const command of Object.keys(COMMAND_FLAGS)) {
    const r = await f.run([...command.split(' '), '--json', '--not-a-real-flag', 'x']);
    assert.equal(r.code, 1, command);
    assert.equal(json(r, 1).error, 'usage_error', command);
    assert.match(json(r, 1).detail, /not-a-real-flag/, command);
  }
  assert.equal(f.requests.length, 0);
});

test('global flags work before commands and between nested commands', async (t) => {
  const f = await fixture(t);
  for (const args of [
    ['--json', '--instance', f.url, 'contacts'],
    ['--instance', f.url, 'contacts', '--json'],
    ['invoice', '--json', 'payment', '--instance', f.url, 'add', '--id', 'inv', '--amount', '19.99'],
  ]) json(await f.run(args));
  assert.equal(f.requests.at(-1).url.pathname, '/v1/invoices/inv/payments');
  assert.equal(f.requests.at(-1).body.amount_eur, '19.99');
});

test('JSON flags never consume following positionals; invalid/duplicate flags fail', async (t) => {
  const f = await fixture(t);
  for (const args of [['bookings', '--limit'], ['bookings', '--limit', '2', '--limit', '3'], ['bookings', '--json=garbage'], ['bookings', '-x'], ['bookings', 'typo']]) {
    const r = await f.run(['--json', ...args]);
    assert.equal(json(r, 1).error, 'usage_error', args.join(' '));
  }
  assert.equal(f.requests.length, 0);
});

test('config and auth always produce JSON; explicit login persists instance and private files', async (t) => {
  const f = await fixture(t, { auth: false });
  assert.equal(json(await f.run(['auth', 'login', '--instance', f.url, '--token', f.token, '--json'])).ok, true);
  assert.equal(JSON.parse(await readFile(path.join(f.configDir, 'config.json'))).instance, f.url);
  assert.equal(json(await f.run(['config', 'get', '--json'])).instance, f.url);
  json(await f.run(['auth', 'whoami', '--json']));
  assert.ok(!JSON.stringify(json(await f.run(['config', 'get', '--json']))).includes(f.token));
  assert.equal((await stat(f.configDir)).mode & 0o777, 0o700);
  for (const name of ['config.json', 'instances.json']) assert.equal((await stat(path.join(f.configDir, name))).mode & 0o777, 0o600);
  assert.equal(json(await f.run(['auth', 'logout', '--json'])).ok, true);
  json(await f.run(['config', 'set', 'instance', f.url, '--json']));
});

test('invalid token syntax is rejected before health or credentials writes', async (t) => {
  const f = await fixture(t, { auth: false });
  for (const token of ['va_short', `va_${'z'.repeat(48)}`, `va_${'a'.repeat(47)}`, ` va_${'a'.repeat(48)}`]) {
    assert.equal(json(await f.run(['--json', 'auth', 'login', '--instance', f.url, '--token', token]), 1).error, 'usage_error');
  }
  assert.equal(f.requests.length, 0);
});

test('health failures exit nonzero in JSON; HTTP error code and validation detail survive', async (t) => {
  const f = await fixture(t, { handler: (r) => ({ status: r.url.pathname === '/health' ? 503 : 422, body: r.url.pathname === '/health' ? { error: 'unavailable' } : { error: 'unprocessable', unknown_fields: ['typo'], valid_fields: ['name'] } }) });
  assert.equal((await f.run(['health', '--json'])).code, 1);
  const error = json(await f.run(['contacts', '--json']), 1);
  assert.equal(error.error, 'unprocessable');
  assert.equal(error.status, 422);
  assert.deepEqual(error.unknown_fields, ['typo']);
  assert.deepEqual(error.valid_fields, ['name']);
});

test('unknown commands and missing auth are structured usage errors', async (t) => {
  const f = await fixture(t, { auth: false });
  for (const args of [['nonsense'], ['auth', 'login'], ['config', 'typo'], ['worktime', 'last']]) {
    assert.equal(json(await f.run(['--json', ...args]), 1).error, 'usage_error');
  }
});

test('instance precedence and logout use the actual local-or-home credential store', async (t) => {
  const f = await fixture(t);
  await mkdir(path.join(f.cwd, '.accounting'));
  await writeFile(path.join(f.cwd, '.accounting/accounting.json'), JSON.stringify({ instance: 'https://local.invalid' }));
  assert.equal(json(await f.run(['config', 'get', '--json'])).instance, 'https://local.invalid');
  assert.equal(json(await f.run(['config', 'get', '--json'], { ACCOUNTING_INSTANCE: 'https://env.invalid' })).instance, 'https://env.invalid');
  assert.equal(json(await f.run(['config', 'get', '--instance', f.url, '--json'], { ACCOUNTING_INSTANCE: 'https://env.invalid' })).instance, f.url);
  json(await f.run(['auth', 'logout', '--instance', f.url, '--json']));
  const store = JSON.parse(await readFile(path.join(f.configDir, 'instances.json')));
  assert.equal(store[new URL(f.url).host], undefined);
});

test('list JSON preserves the unmodified API pagination envelope', async (t) => {
  const body = { items: [{ id: 'r' }], total: 38, page: 2, limit: 3, has_more: true };
  const f = await fixture(t, { handler: () => ({ body }) });
  for (const command of ['bookings', 'documents', 'contacts', 'articles', 'invoices', 'quotes', 'assets', 'worktime', 'trips', 'skr']) {
    assert.deepEqual(json(await f.run([command, '--json', '--page', '2', '--limit', '3'])), body, command);
    assert.equal(f.requests.at(-1).url.searchParams.get('page'), '2');
    assert.equal(f.requests.at(-1).url.searchParams.get('limit'), '3');
  }
});

test('config get lists effective local and fallback home keys, redacted', async (t) => {
  const f = await fixture(t);
  await mkdir(path.join(f.cwd, '.accounting'));
  const secondToken = `va_${'b'.repeat(48)}`;
  await writeFile(path.join(f.cwd, '.accounting/instances.json'), JSON.stringify({ 'second.example.test': { apiKey: secondToken } }), { mode: 0o600 });
  const r = await f.run(['config', 'get', '--json']);
  const data = json(r);
  assert.deepEqual(data.tokens.map((x) => x.host).sort(), [new URL(f.url).host, 'second.example.test'].sort());
  assert.ok(!r.stdout.includes(f.token) && !r.stdout.includes(secondToken));
});
