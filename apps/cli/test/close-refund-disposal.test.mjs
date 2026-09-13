import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './helpers.mjs';

const ID = 'ABCDEF01-2345-4678-9ABC-DEF012345678';
const DOC = '11111111-2222-4333-8444-555555555555';
const opts = (values) => Object.entries(values).flatMap(([key, value]) => [`--${key}`, typeof value === 'string' ? value : JSON.stringify(value)]);
const call = (command, values) => [...command.split(' '), ID, ...opts(values), '--json'];

async function success(f, args, method, pathname, body) {
  const r = await f.run(args);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  const sent = f.requests.at(-1);
  assert.equal(sent.method, method);
  assert.equal(sent.url.pathname, pathname);
  assert.equal(sent.headers.authorization, `Bearer ${f.token}`);
  assert.deepEqual(sent.body, body);
  return r;
}

test('closing errors retain genuine blockers and separate sanitized internal warnings', async (t) => {
  const blocker = { code: 'booking_evidence_missing', action: 'Originalbeleg verknüpfen.', ids: [ID] };
  const warning = { code: 'capture_late', action: 'Interne Frist überschritten.', ids: [ID] };
  const f = await fixture(t, { handler: () => ({ status: 409, body: {
    error: 'closing_blocked',
    blocking_issues: [{ ...blocker, path: '/private/hidden-original' }],
    warning_issues: [{ ...warning, ids: [ID, 23], path: '/private/hidden-warning' }, null, { code: 'incomplete' }],
    path: '/private/hidden-payload',
  } }) });
  const args = ['closing', 'event', 'add', ID, ...opts({ type: 'approved_preparation', 'document-id': DOC, reference: 'Belegreferenz', note: 'Lokale Transportprüfung' }), '--instance', f.url];
  const raw = await f.run([...args, '--json']);
  assert.equal(raw.code, 1);
  assert.equal(raw.stdout, '');
  const error = JSON.parse(raw.stderr);
  assert.equal(error.error, 'closing_blocked');
  assert.deepEqual(error.blocking_issues, [blocker]);
  assert.deepEqual(error.warning_issues, [warning]);
  assert.doesNotMatch(raw.stderr, /\/private\/|incomplete/);
  const human = await f.run(args);
  assert.equal(human.code, 1);
  assert.equal(human.stdout, '');
  const blockers = human.stderr.split('Blocker [blocking_issues]')[1].split('Interne Hinweise [warning_issues, nicht blockierend]')[0];
  assert.match(blockers, /booking_evidence_missing/);
  assert.doesNotMatch(blockers, /capture_late/);
  assert.match(human.stderr, /Interne Hinweise \[warning_issues, nicht blockierend\][\s\S]*capture_late/);
  assert.doesNotMatch(human.stderr, /\/private\//);
  assert.equal(f.requests.length, 2);
  assert.ok(f.requests.every(request => request.url.pathname === `/v1/closings/${ID}/events`));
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
