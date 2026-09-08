import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as client from '../lib/client.mjs';

async function transportFixture(t, handler = (_req, res) => res.end('{"ok":true,"db":true}')) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'accounting-transport-'));
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
    req.resume();
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const filePath = path.join(dir, 'private-customer-receipt.txt');
  const out = path.join(dir, 'private-export.txt');
  await writeFile(filePath, 'PRIVATE_UPLOAD_CONTENT');
  return { url: `http://127.0.0.1:${server.address().port}`, requests, filePath, out, server };
}

// Capture only the diagnostic sink. HTTP still runs over real loopback TCP.
function captureDiagnostics(t) {
  let stderr = '';
  const writeSync = fs.writeSync;
  t.mock.method(fs, 'writeSync', (fd, data, ...args) => {
    if (fd !== process.stderr.fd) return writeSync(fd, data, ...args);
    stderr += data;
    return Buffer.byteLength(data);
  });
  return () => stderr ? stderr.trim().split('\n').map((line) => JSON.parse(line)) : [];
}

function runTransport(kind, f, extra = {}) {
  if (kind === 'request') return client.request(f.url, { method: 'POST', body: { private: 'PRIVATE_BODY' }, ...extra });
  if (kind === 'upload') return client.upload(f.url, { filePath: f.filePath, fields: { private: 'PRIVATE_FIELD' }, ...extra });
  return client.download(f.url, { out: f.out, ...extra });
}

test('transport options wrapper is exported and validates timeout before invoking callback', () => {
  assert.equal(typeof client.withTransportOptions, 'function');
  for (const timeoutMs of [0, -1, 1.5, NaN, Infinity, '10', null, 2 ** 31, Number.MAX_SAFE_INTEGER]) {
    let called = false;
    assert.throws(() => client.withTransportOptions({ timeoutMs }, () => { called = true; }), client.UsageError);
    assert.equal(called, false);
  }
  for (const timeoutMs of [undefined, 1, 2 ** 31 - 1]) {
    assert.equal(client.withTransportOptions({ timeoutMs }, () => 'value'), 'value');
  }
});

for (const kind of ['request', 'upload', 'download']) {
  test(`${kind} diagnostics contain only safe transport metadata and preserve the response`, async (t) => {
    const f = await transportFixture(t, (_req, res) => {
      res.setHeader('x-private-header', 'PRIVATE_RESPONSE_HEADER');
      res.end('{"private":"PRIVATE_RESPONSE_BODY"}');
    });
    const logs = captureDiagnostics(t);
    const result = await client.withTransportOptions({ debug: true }, () => runTransport(kind, {
      ...f, url: `${f.url}/PRIVATE_BASE_ID`,
    }, {
      path: '/v1/documents/PRIVATE_PATH_ID?embedded=PRIVATE_EMBEDDED_QUERY',
      query: { search: 'PRIVATE_QUERY_EMAIL@example.test' }, token: 'PRIVATE_TOKEN',
    }));
    if (kind === 'download') assert.equal(await readFile(f.out, 'utf8'), '{"private":"PRIVATE_RESPONSE_BODY"}');
    else assert.deepEqual(result, { private: 'PRIVATE_RESPONSE_BODY' });
    assert.equal(f.requests.length, 1);
    assert.equal(logs().length, 1);
    const [entry] = logs();
    assert.equal(entry.method, kind === 'download' ? 'GET' : 'POST');
    assert.equal(entry.origin, f.url);
    assert.equal(entry.status, 200);
    assert.equal(entry.result, 'http');
    assert.ok(Number.isFinite(entry.elapsedMs) && entry.elapsedMs >= 0);
    assert.doesNotMatch(JSON.stringify(entry), /PRIVATE_|authorization|headers|body|query|private-customer/i);
  });

  for (const phase of ['headers', 'body', 'error-body']) {
    test(`${kind} times out during ${phase}, never retries and does not write partial downloads`, async (t) => {
      const f = await transportFixture(t, (_req, res) => {
        if (phase !== 'headers') {
          res.writeHead(phase === 'error-body' ? 503 : 200, { 'Content-Type': 'application/json' });
          res.write('{"private":"PRIVATE_PARTIAL_BODY');
        }
      });
      await writeFile(f.out, 'previous output');
      const logs = captureDiagnostics(t);
      await assert.rejects(client.withTransportOptions({ debug: true, timeoutMs: 100 }, () => runTransport(kind, f)), (err) => {
        assert.ok(err instanceof client.ApiError);
        assert.equal(err.status, 0);
        return true;
      });
      assert.equal(f.requests.length, 1);
      assert.equal(await readFile(f.out, 'utf8'), 'previous output');
      assert.equal(logs().length, 1);
      assert.equal(logs()[0].result, 'timeout');
      assert.equal(logs()[0].status, phase === 'headers' ? 0 : phase === 'error-body' ? 503 : 200);
      assert.doesNotMatch(JSON.stringify(logs()), /PRIVATE_/);
    });
  }
}

test('health inherits the override and remains a structured failure on timeout', async (t) => {
  const f = await transportFixture(t, (_req, res) => { res.write('{"ok":'); });
  const logs = captureDiagnostics(t);
  const result = await client.withTransportOptions({ debug: true, timeoutMs: 100 }, () => client.health(f.url));
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
  assert.equal(logs().length, 1);
  assert.equal(logs()[0].result, 'timeout');
  assert.equal(f.requests.length, 1);
});

test('debug is opt-in and options are isolated across concurrent and nested async calls', async (t) => {
  const f = await transportFixture(t);
  const logs = captureDiagnostics(t);
  await client.request(f.url);
  await Promise.all([
    client.withTransportOptions({ debug: true, timeoutMs: 1000 }, async () => {
      await Promise.resolve();
      await client.request(f.url);
      await client.withTransportOptions({ debug: false }, () => client.request(f.url));
      await client.request(f.url);
    }),
    client.withTransportOptions({ debug: false }, () => client.request(f.url)),
  ]);
  await client.request(f.url);
  assert.equal(logs().length, 2);
  assert.equal(f.requests.length, 6);
});

test('timeout options remain isolated across concurrent operations', async (t) => {
  const f = await transportFixture(t, (_req, res) => {
    const timer = setTimeout(() => res.end('{"ok":true}'), 200);
    res.on('close', () => clearTimeout(timer));
  });
  const results = await Promise.allSettled([
    client.withTransportOptions({ timeoutMs: 50 }, () => client.request(f.url)),
    client.withTransportOptions({ timeoutMs: 1000 }, () => client.request(f.url)),
  ]);
  assert.equal(results[0].status, 'rejected');
  assert.equal(results[0].reason.status, 0);
  assert.deepEqual(results[1], { status: 'fulfilled', value: { ok: true } });
  assert.equal(f.requests.length, 2);
});

test('diagnostic sink failures do not replace successful API results', async (t) => {
  const f = await transportFixture(t);
  const original = fs.writeSync;
  t.mock.method(fs, 'writeSync', (fd, ...args) => {
    if (fd === process.stderr.fd) throw new Error('broken diagnostic sink');
    return original(fd, ...args);
  });
  assert.deepEqual(await client.withTransportOptions({ debug: true }, () => client.request(f.url)), { ok: true, db: true });
});

test('HTTP errors keep status and API body but never echo them in diagnostics or retry', async (t) => {
  const f = await transportFixture(t, (_req, res) => {
    res.writeHead(503);
    res.end('{"error":"PRIVATE_API_ERROR","token":"PRIVATE_TOKEN"}');
  });
  const logs = captureDiagnostics(t);
  for (const kind of ['request', 'upload', 'download']) {
    await assert.rejects(client.withTransportOptions({ debug: true }, () => runTransport(kind, f)), (err) => {
      assert.equal(err.status, 503);
      assert.deepEqual(err.body, { error: 'PRIVATE_API_ERROR', token: 'PRIVATE_TOKEN' });
      return true;
    });
  }
  assert.equal(f.requests.length, 3);
  assert.equal(logs().length, 3);
  assert.ok(logs().every((entry) => entry.status === 503 && entry.result === 'http'));
  assert.doesNotMatch(JSON.stringify(logs()), /PRIVATE_/);
});

test('connection failures produce safe diagnostics without exception text or credentials', async (t) => {
  const f = await transportFixture(t);
  const logs = captureDiagnostics(t);
  // Fetch rejects userinfo without sending a request; never log its exception text.
  const url = f.url.replace('http://', 'http://PRIVATE_USER:PRIVATE_PASSWORD@');
  await assert.rejects(client.withTransportOptions({ debug: true }, () => client.request(url, { path: '/PRIVATE_PATH' })), client.ApiError);
  assert.equal(logs().length, 1);
  assert.equal(logs()[0].origin, f.url);
  assert.equal(logs()[0].status, 0);
  assert.equal(logs()[0].result, 'connection_error');
  assert.doesNotMatch(JSON.stringify(logs()), /PRIVATE_/);
  assert.equal(f.requests.length, 0);
});

test('malformed targets still report a safe connection result', async (t) => {
  const logs = captureDiagnostics(t);
  await assert.rejects(client.withTransportOptions({ debug: true }, () => client.request('PRIVATE_INVALID_URL', { method: 'PRIVATE_METHOD' })), client.ApiError);
  assert.equal(logs().length, 1);
  assert.equal(logs()[0].origin, 'unknown');
  assert.equal(logs()[0].method, 'OTHER');
  assert.equal(logs()[0].result, 'connection_error');
  assert.doesNotMatch(JSON.stringify(logs()), /PRIVATE_/);
});

test('actual subprocess stderr is JSON-lines while stdout remains the unchanged API JSON', async (t) => {
  const f = await transportFixture(t);
  const moduleUrl = new URL('../lib/client.mjs', import.meta.url).href;
  const source = `
    import { request, withTransportOptions } from ${JSON.stringify(moduleUrl)};
    const data = await withTransportOptions({ debug: true, timeoutMs: 1000 }, () => request(${JSON.stringify(f.url)}, { path: '/PRIVATE_PATH', query: { search: 'PRIVATE_QUERY' }, token: 'PRIVATE_TOKEN' }));
    process.stdout.write(JSON.stringify(data));
  `;
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], { env });
  let stdout = '', stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  assert.equal(code, 0, stderr);
  assert.equal(stdout, '{"ok":true,"db":true}');
  const lines = stderr.trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).origin, f.url);
  assert.equal(JSON.parse(lines[0]).status, 200);
  assert.doesNotMatch(stderr, /PRIVATE_/);
});

test('existing defaults and explicit per-call timeouts survive unless context overrides them', async (t) => {
  const f = await transportFixture(t);
  const durations = [];
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms) => { durations.push(ms); return timeout(ms); });
  await client.request(f.url);
  await client.upload(f.url, { filePath: f.filePath });
  await client.download(f.url, { out: f.out });
  await client.health(f.url);
  await client.withTransportOptions({ debug: false }, () => client.request(f.url, { timeoutMs: 2000 }));
  await client.withTransportOptions({ timeoutMs: 3000 }, async () => {
    await client.request(f.url, { timeoutMs: 2000 });
    await client.upload(f.url, { filePath: f.filePath, timeoutMs: 2000 });
    await client.download(f.url, { out: f.out, timeoutMs: 2000 });
    await client.health(f.url);
  });
  assert.deepEqual(durations, [15000, 60000, 60000, 10000, 2000, 3000, 3000, 3000, 3000]);
});
