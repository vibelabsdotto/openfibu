import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setup } from './setup.mjs';

function folder(t) {
  const root = mkdtempSync(join(tmpdir(), 'openfibu-setup-'));
  t.after(() => rmSync(root, { recursive: true }));
  return { root, env: join(root, '.env') };
}

test('setup creates secrets once and never changes them', (t) => {
  const { root, env } = folder(t);
  assert.equal(setup(root).created, true);
  const first = readFileSync(env, 'utf8');
  assert.equal(statSync(env).mode & 0o777, 0o600);
  const secrets = [...first.matchAll(/^(?:\w+_PASSWORD|BETTER_AUTH_SECRET)=([0-9a-f]{64})$/gm)].map((m) => m[1]);
  assert.equal(new Set(secrets).size, 4);
  assert.equal(Buffer.from(/^FINTS_CREDENTIALS_KEY=(.+)$/m.exec(first)[1], 'base64').length, 32);

  assert.deepEqual(setup(root), { created: false, added: [] });
  assert.equal(readFileSync(env, 'utf8'), first);
});

test('setup keeps an existing file and only adds what is missing', (t) => {
  const { root, env } = folder(t);
  // Edited on Windows: CRLF, no newline at the end, one value left empty on purpose.
  const own = 'POSTGRES_PASSWORD=mine\r\nOPENFIBU_PORT=8080\r\nFINTS_CREDENTIALS_KEY=';
  writeFileSync(env, own);
  const { created, added } = setup(root);
  assert.equal(created, false);
  assert.ok(added.includes('DB_OWNER_PASSWORD'));
  assert.ok(!added.some((key) => ['POSTGRES_PASSWORD', 'OPENFIBU_PORT', 'FINTS_CREDENTIALS_KEY'].includes(key)));
  assert.ok(readFileSync(env, 'utf8').startsWith(`${own}\nCOMPOSE_FILE=`));
});

test('the administrator and owner logins never reach the API', (t) => {
  const { root, env } = folder(t);
  setup(root);
  const secret = (key) => new RegExp(`^${key}=(.+)$`, 'm').exec(readFileSync(env, 'utf8'))[1];
  const { services } = JSON.parse(execFileSync('docker', [
    'compose', '--env-file', env, '-f', 'compose.selfhost.yaml', '--profile', '*', 'config', '--format', 'json',
  ], { cwd: new URL('../../', import.meta.url), env: { PATH: process.env.PATH }, encoding: 'utf8' }));

  const holders = (key) => Object.keys(services)
    .filter((name) => JSON.stringify(services[name]).includes(secret(key))).sort();
  assert.deepEqual(holders('POSTGRES_PASSWORD'), ['db-roles', 'postgres']);
  assert.deepEqual(holders('DB_OWNER_PASSWORD'), ['db-roles', 'db-upgrade', 'files-move']);
  assert.deepEqual(holders('DB_RUNTIME_PASSWORD'), ['api', 'db-roles', 'invite']);
  assert.equal(services.api.depends_on['db-upgrade'].condition, 'service_completed_successfully');

  // Docker equals administrator rights: one service has it, and only the API reaches that one.
  const users = (part) => Object.keys(services).filter((name) => JSON.stringify(services[name]).includes(part));
  assert.deepEqual(users('docker.sock'), ['updater']);
  assert.deepEqual(Object.keys(services.updater.networks), ['updates']);
  assert.deepEqual(Object.keys(services).filter((name) => 'updates' in (services[name].networks ?? {})), ['api', 'updater']);

  // Without the https profile only the web app is reachable, and only from this machine.
  const { https, ...local } = services;
  assert.deepEqual(https.profiles, ['https']);
  const ports = Object.entries(local).flatMap(([name, { ports = [] }]) => ports.map((p) => `${name} ${p.host_ip}:${p.published}`));
  assert.deepEqual(ports, ['web 127.0.0.1:3080']);
});
