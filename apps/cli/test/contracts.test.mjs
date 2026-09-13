import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './helpers.mjs';
import { CATALOG, HANDLERS } from '../lib/run.mjs';
import { completionScript, llmsDocs } from '../lib/catalog.mjs';

function json(result, code = 0) {
  assert.equal(result.code, code, result.stderr || result.stdout);
  return JSON.parse(code ? result.stderr : result.stdout);
}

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

test('retired document scan is absent from commands, help, completion and generated docs and sends no request', async (t) => {
  const f = await fixture(t);
  assert.equal(Object.hasOwn(HANDLERS, 'document scan'), false);
  assert.equal(CATALOG.commands.some(command => command.name === 'document scan'), false);
  const catalog = json(await f.run(['commands', '--json']));
  assert.equal(catalog.commands.some(command => command.name === 'document scan'), false);
  assert.doesNotMatch(json(await f.run(['document', '--help', '--json'])).help, /\bscan\b/);
  for (const shell of ['bash', 'zsh']) assert.doesNotMatch(completionScript(CATALOG, shell), /\bscan\b/);
  for (const full of [false, true]) {
    const content = llmsDocs(CATALOG, full);
    assert.doesNotMatch(content, /document scan|quarantined|clamav/i);
    assert.equal(await readFile(new URL(full ? '../llms-full.txt' : '../llms.txt', import.meta.url), 'utf8'), content);
  }
  const error = json(await f.run(['document', 'scan', '--id', '00000000-0000-4000-8000-000000000001', '--json']), 1);
  assert.equal(error.error, 'usage_error');
  assert.match(error.detail, /Unbekannter Befehl/);
  assert.equal(f.requests.length, 0);
});

test('optional capture policy and bank status help stay available without a write or UStVA prerequisite', async (t) => {
  const f = await fixture(t);
  for (const name of ['booking capture-policy', 'booking capture-policy add', 'booking evidence list', 'booking evidence add', 'account history']) {
    assert.ok(CATALOG.commands.some(command => command.name === name), name);
  }
  for (const args of [['booking', '--help'], ['bookings', '--help'], ['booking', 'show', '--help']]) {
    const help = json(await f.run([...args, '--instance', f.url, '--json'])).help;
    assert.match(help, /allocation_status/);
    assert.match(help, /journal_status/);
    assert.match(help, /linked.*keine Festschreibung/);
  }
  const policyHelp = json(await f.run(['booking', 'capture-policy', 'add', '--help', '--instance', f.url, '--json'])).help;
  assert.match(policyHelp, /optional/i);
  assert.match(policyHelp, /keine Voraussetzung für Bankimport, Festschreibung oder UStVA/);
  assert.match(policyHelp, /keine Rückdatierung/);
  for (const full of [false, true]) {
    const content = llmsDocs(CATALOG, full);
    assert.match(content, /warning_issues/);
    assert.match(content, /allocation_status/);
    assert.doesNotMatch(content, /capture_policy_missing(?!_at_capture)/);
    assert.equal(await readFile(new URL(full ? '../llms-full.txt' : '../llms.txt', import.meta.url), 'utf8'), content);
  }
  assert.equal(f.requests.length, 0);
});

test('bank allocation and journal status render independently and legacy linked never implies posted', async (t) => {
  const rows = [
    { id: 'bank-unassigned', type: 'bank', status: 'open', lifecycle: 'draft', allocation_status: 'unassigned', journal_status: 'unposted' },
    { id: 'bank-partial', type: 'bank', status: 'linked', lifecycle: 'draft', allocation_status: 'partial', journal_status: 'partial' },
    { id: 'bank-draft', type: 'bank', status: 'linked', lifecycle: 'posted', allocation_status: 'complete', journal_status: 'unposted' },
    { id: 'bank-posted', type: 'bank', status: 'linked', lifecycle: 'draft', allocation_status: 'complete', journal_status: 'posted' },
    { id: 'bank-legacy', type: 'bank', status: 'linked', lifecycle: 'posted' },
    { id: 'bank-unknown', type: 'bank', status: 'ok', allocation_status: 'future-allocation', journal_status: 'future-journal' },
    { id: 'entry-posted', type: 'entry', status: 'ok', lifecycle: 'posted', allocation_status: null, journal_status: null },
  ];
  const data = { bookings: rows, total: rows.length };
  const f = await fixture(t, { handler: () => ({ body: data }) });
  const list = await f.run(['bookings', '--instance', f.url]);
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /Zuordnung\s+Journal/);
  for (const code of ['unassigned', 'partial', 'complete', 'unposted', 'posted']) assert.ok(list.stdout.includes(`[${code}]`), code);
  assert.deepEqual(json(await f.run(['bookings', '--instance', f.url, '--json'])), data);
  for (const row of rows) {
    f.setHandler(() => ({ body: row }));
    const detail = await f.run(['booking', 'show', row.id, '--instance', f.url]);
    assert.equal(detail.code, 0, detail.stderr);
    assert.match(detail.stdout, new RegExp(`Status: +${row.status}`));
    assert.match(detail.stdout, new RegExp(`lifecycle: +${row.lifecycle ?? 'Unbekannt'}`));
    if (row.type === 'entry') {
      assert.doesNotMatch(detail.stdout, /Zuordnung:|Journal:/);
    } else if (row.id === 'bank-legacy' || row.id === 'bank-unknown') {
      assert.match(detail.stdout, /Zuordnung: Unbekannt/);
      assert.match(detail.stdout, /Journal: Unbekannt/);
      assert.doesNotMatch(detail.stdout, /\[posted\]|\[complete\]/);
    } else {
      assert.ok(detail.stdout.includes(`[${row.allocation_status}]`));
      assert.ok(detail.stdout.includes(`[${row.journal_status}]`));
    }
    assert.deepEqual(json(await f.run(['booking', 'show', row.id, '--instance', f.url, '--json'])), row);
  }
  assert.ok(f.requests.every(request => request.method === 'GET'));
});

test('controls keep internal timing warnings separate from evidence blockers and retain raw history', async (t) => {
  const data = {
    policy: null,
    items: [{ booking_id: 'source-id', history_gap: true, capture_reviewed: false, issues: ['capture_history_gap', 'booking_evidence_missing'] }],
    total: 1,
    blocking_issues: [{ code: 'booking_evidence_missing', action: 'Originalbeleg verknüpfen.', ids: ['source-id'] }],
    warning_issues: [{ code: 'capture_history_gap', action: 'Historischen Zeitpunkt offenlassen.', ids: ['source-id'] }],
  };
  const f = await fixture(t, { handler: () => ({ body: data }) });
  const args = ['booking', 'controls', '--instance', f.url];
  const result = await f.run(args);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /Erfassungsrichtlinie: Nicht hinterlegt, optional/);
  const blockers = result.stdout.split('Blocker [blocking_issues]')[1].split('Interne Hinweise [warning_issues, nicht blockierend]')[0];
  assert.match(blockers, /booking_evidence_missing/);
  assert.doesNotMatch(blockers, /capture_history_gap/);
  assert.match(result.stdout, /Interne Hinweise \[warning_issues, nicht blockierend\][\s\S]*capture_history_gap/);
  assert.match(result.stdout, /"capture_reviewed": false/);
  assert.deepEqual(json(await f.run([...args, '--json'])), data);
  f.setHandler(() => ({ body: { ...data, blocking_issues: [] } }));
  const warningsOnly = await f.run(args);
  assert.equal(warningsOnly.code, 0, warningsOnly.stderr);
  assert.match(warningsOnly.stdout, /Blocker \[blocking_issues\]\nKeine\./);
  f.setHandler(() => ({ body: { policy: null, items: [] } }));
  const legacy = await f.run(args);
  assert.equal(legacy.code, 0, legacy.stderr);
  assert.match(legacy.stdout, /Nicht vom Server geliefert/);
  assert.doesNotMatch(legacy.stdout, /\nKeine\./);
  f.setHandler(() => ({ body: null }));
  assert.equal(json(await f.run(['booking', 'capture-policy', '--instance', f.url, '--json'])), null);
  assert.ok(f.requests.every(request => request.method === 'GET'));
});

test('document download retains authenticated original bytes and private output', async (t) => {
  const bytes = Buffer.from([37, 80, 68, 70, 45, 49, 46, 52, 10, 0, 255]);
  const f = await fixture(t, { handler: () => ({ bytes, type: 'application/pdf' }) });
  const id = '00000000-0000-4000-8000-000000000001';
  const out = path.join(f.cwd, 'original.pdf');
  json(await f.run(['document', 'download', '--id', id, '--out', out, '--json']));
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].method, 'GET');
  assert.equal(f.requests[0].url.pathname, `/v1/documents/${id}/file`);
  assert.equal(f.requests[0].headers.authorization, `Bearer ${f.token}`);
  assert.deepEqual(await readFile(out), bytes);
  assert.equal((await stat(out)).mode & 0o777, 0o600);
});
