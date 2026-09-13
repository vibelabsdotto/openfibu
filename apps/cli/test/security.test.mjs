import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, stat, mkdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './helpers.mjs';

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
