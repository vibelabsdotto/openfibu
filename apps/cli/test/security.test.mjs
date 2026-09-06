import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, stat, mkdir, symlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fixture } from './helpers.mjs';
import { HANDLERS } from '../lib/run.mjs';

test('every routed command rejects unknown flags and its help is JSON without connecting', async (t) => {
  const f = await fixture(t, { auth: false });
  for (const command of Object.keys(HANDLERS)) {
    const bad = await f.run([...command.split(' '), '--typo', 'x', '--json']);
    assert.equal(bad.code, 1, command);
    assert.equal(JSON.parse(bad.stderr).error, 'usage_error', command);
    const help = await f.run(['--json', ...command.split(' '), '--help']);
    assert.equal(help.code, 0, command);
    assert.equal(typeof JSON.parse(help.stdout).help, 'string', command);
  }
  assert.equal(f.requests.length, 0);
});

test('login never saves keys after HTTP rejection, malformed success or unhealthy payload', async (t) => {
  const f = await fixture(t, { auth: false });
  for (const response of [
    { status: 401, body: { error: 'unauthorized' } },
    { type: 'text/html', bytes: '<html>Proxy error</html>' },
    { body: { ok: false, db: false } },
    { body: { ok: true, db: false } },
  ]) {
    f.setHandler(() => response);
    const r = await f.run(['auth', 'login', '--instance', f.url, '--token', f.token, '--json']);
    assert.equal(r.code, 1, r.stdout);
    JSON.parse(r.stderr);
    await assert.rejects(stat(path.join(f.configDir, 'instances.json')), { code: 'ENOENT' });
  }
  f.setHandler((r) => r.url.pathname === '/health' ? { body: { ok: true, db: true } } : { status: 401, body: { error: 'unauthorized' } });
  assert.equal((await f.run(['auth', 'login', '--instance', f.url, '--token', f.token, '--json'])).code, 1);
  await assert.rejects(stat(path.join(f.configDir, 'instances.json')), { code: 'ENOENT' });
});

test('JSON, multipart and download errors never leak token strings', async (t) => {
  const f = await fixture(t);
  f.setHandler(() => ({ status: 403, body: { error: `forbidden ${f.token}`, detail: f.token } }));
  const file = path.join(f.cwd, 'receipt.pdf');
  await writeFile(file, '%PDF-1.7');
  for (const args of [['contacts'], ['document', 'add', file], ['export', 'backup', '--out', path.join(f.cwd, 'out')]]) {
    const r = await f.run([...args, '--json']);
    assert.equal(r.code, 1);
    assert.ok(!r.stdout.includes(f.token) && !r.stderr.includes(f.token));
    JSON.parse(r.stderr);
  }
});

test('malformed config is not silently discarded or overwritten; symlink stores are not followed', async (t) => {
  const f = await fixture(t);
  const file = path.join(f.configDir, 'instances.json');
  await writeFile(file, '{broken');
  const r = await f.run(['auth', 'login', '--instance', f.url, '--token', f.token, '--json']);
  assert.equal(r.code, 1);
  assert.equal(await readFile(file, 'utf8'), '{broken');
  await mkdir(path.join(f.cwd, '.accounting'));
  const target = path.join(f.cwd, 'elsewhere');
  await writeFile(target, '{}', { mode: 0o644 });
  await symlink(target, path.join(f.cwd, '.accounting/instances.json'));
  assert.equal((await f.run(['auth', 'login', '--instance', f.url, '--token', f.token, '--json'])).code, 1);
  assert.equal(await readFile(target, 'utf8'), '{}');
});

test('unsafe instance URLs fail before credentials are read or HTTP is sent', async (t) => {
  const f = await fixture(t);
  for (const instance of ['ftp://example.test', 'https://user:password@example.test', 'https://example.test?token=secret', 'https://example.test#fragment', 'http://example.test', 'not-a-url']) {
    const r = await f.run(['health', '--instance', instance, '--json']);
    assert.equal(r.code, 1);
    assert.equal(JSON.parse(r.stderr).error, 'usage_error');
    assert.ok(!r.stderr.includes('password'));
  }
  assert.equal(f.requests.length, 0);
});

test('public invitation redemption needs no stored token and preserves exact private password bytes', async (t) => {
  const f = await fixture(t, { auth: false });
  const file = path.join(f.cwd, 'password');
  const password = `  ${randomBytes(16).toString('hex')}  `;
  await writeFile(file, password, { mode: 0o600 });
  const token = `vai_${randomBytes(32).toString('hex')}`;
  const r = await f.run(['user', 'accept-invitation', '--instance', f.url, '--token', token, '--password-file', file, '--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(f.requests[0].headers.authorization, undefined);
  assert.deepEqual(f.requests[0].body, { token, password });
});

test('session-only administration returns explicit API denial instead of claiming success', async (t) => {
  const f = await fixture(t, { handler: () => ({ status: 403, body: { error: 'session_required' } }) });
  for (const args of [['tokens', 'create', '--name', 'Fixture'], ['user', 'invite', '--email', 'test@example.test']]) {
    const r = await f.run([...args, '--json']);
    assert.equal(r.code, 1);
    assert.equal(JSON.parse(r.stderr).error, 'session_required');
    assert.equal(r.stdout, '');
  }
});

test('report CSV and WISO commit flags reach the right endpoints without JSON file corruption', async (t) => {
  const f = await fixture(t);
  const out = path.join(f.cwd, 'statement.csv');
  f.setHandler(() => ({ type: 'text/csv', bytes: 'account,amount\n1800,10.00\n' }));
  const r = await f.run(['report', 'account-statement', '--as-of', '2026-09-01', '--format', 'csv', '--out', out, '--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(await readFile(out, 'utf8'), /^account,amount/);
  assert.equal(f.requests.at(-1).url.searchParams.get('format'), 'csv');
  const input = path.join(f.cwd, 'wiso.csv');
  await writeFile(input, 'fixture');
  f.setHandler(() => ({ body: { preview: [], errors: [], written: 1 } }));
  for (const commit of [false, true]) {
    const r = await f.run(['import', 'wiso', ...(commit ? ['--commit'] : []), input, '--json']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(f.requests.at(-1).url.searchParams.get('commit'), commit ? 'true' : null);
  }
});

test('token scope/expiry options are typed and session_required stays explicit', async (t) => {
  const f = await fixture(t, { handler: () => ({ status: 403, body: { error: 'session_required' } }) });
  const r = await f.run(['tokens', 'create', '--name', 'Fixture', '--scopes', '["read","write"]', '--expires-in-days', '30', '--json']);
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.stderr).error, 'session_required');
  assert.deepEqual(f.requests[0].body, { name: 'Fixture', scopes: ['read', 'write'], expiresInDays: 30 });
});

test('symlink configuration directories cannot redirect credentials or change target permissions', async (t) => {
  const f = await fixture(t, { auth: false });
  const elsewhere = path.join(f.cwd, 'elsewhere');
  await mkdir(elsewhere, { mode: 0o755 });
  await symlink(elsewhere, path.join(f.cwd, '.accounting'));
  const before = (await stat(elsewhere)).mode;
  const r = await f.run(['auth', 'login', '--instance', f.url, '--token', f.token, '--json']);
  assert.equal(r.code, 1, r.stdout);
  assert.equal((await stat(elsewhere)).mode, before);
  await assert.rejects(stat(path.join(elsewhere, 'instances.json')), { code: 'ENOENT' });
});
