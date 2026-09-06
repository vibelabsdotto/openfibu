import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const cliRoot = fileURLToPath(new URL('../', import.meta.url));
export const bin = path.join(cliRoot, 'bin/vibe-accounting.js');

/** Real TCP/HTTP transport, isolated credentials and cwd for every test. Not API E2E. */
export async function fixture(t, options = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'accounting-cli-test-'));
  const cwd = path.join(home, 'workspace');
  await mkdir(cwd, { mode: 0o700 });
  const token = `va_${randomBytes(24).toString('hex')}`;
  const requests = [];
  let handler = options.handler;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString();
    const record = { method: req.method, url: new URL(req.url, 'http://fixture'), headers: req.headers, text };
    if (req.headers['content-type']?.includes('application/json') && text) record.body = JSON.parse(text);
    requests.push(record);
    const reply = await handler?.(record) ?? { body: record.url.pathname === '/health' ? { ok: true, db: true } : { id: 'fixture-id', ...record.body } };
    res.writeHead(reply.status ?? 200, { 'Content-Type': reply.type ?? 'application/json', ...reply.headers });
    res.end(reply.bytes ?? JSON.stringify(reply.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const configDir = path.join(home, '.config/vibe-accounting');
  if (options.auth !== false) {
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    await writeFile(path.join(configDir, 'instances.json'), JSON.stringify({ [new URL(url).host]: { apiKey: token } }), { mode: 0o600 });
    await writeFile(path.join(configDir, 'config.json'), JSON.stringify({ instance: url }), { mode: 0o600 });
  }
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(home, { recursive: true, force: true });
  });
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config') };
  delete env.ACCOUNTING_INSTANCE;
  delete env.NODE_OPTIONS;
  async function run(args, overrides = {}) {
    const child = spawn(process.execPath, [bin, ...args], { cwd, env: { ...env, ...overrides } });
    let stdout = '', stderr = '';
    child.stdout.on('data', (v) => { stdout += v; });
    child.stderr.on('data', (v) => { stderr += v; });
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    return { code, stdout, stderr };
  }
  return { home, cwd, configDir, token, requests, url, run, setHandler(fn) { handler = fn; } };
}
