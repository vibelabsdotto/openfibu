import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as client from '../lib/client.mjs';

async function transportFixture(t, handler) {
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
  const out = path.join(dir, 'private-export.txt');
  return { url: `http://127.0.0.1:${server.address().port}`, requests, out };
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
  return client.download(f.url, { out: f.out, ...extra });
}

for (const kind of ['request', 'download']) {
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

  for (const phase of [kind === 'request' ? 'headers' : 'body']) {
    test(`${kind} times out during ${phase}, never retries and does not write partial downloads`, async (t) => {
      const f = await transportFixture(t, (_req, res) => {
        if (phase !== 'headers') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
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
      assert.equal(logs()[0].status, phase === 'headers' ? 0 : 200);
      assert.doesNotMatch(JSON.stringify(logs()), /PRIVATE_/);
    });
  }
}
