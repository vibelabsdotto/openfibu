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

const repo = new URL('../../', import.meta.url);
const config = (file, env, ...options) => JSON.parse(execFileSync('docker', [
  'compose', '--env-file', env, '-f', file, ...options, 'config', '--format', 'json',
], { cwd: repo, env: { PATH: process.env.PATH }, encoding: 'utf8' }));

test('documents lie in the volume, a folder or a bucket, and every service agrees', (t) => {
  const { root, env } = folder(t);
  setup(root);
  const template = readFileSync(env, 'utf8');
  const users = ({ services }) => ['api', 'files-check', 'files-move'].map((name) => services[name]);
  const mount = (service) => {
    const { type, source } = service.volumes.find(({ target }) => target === '/data');
    return `${type} ${source}`;
  };
  assert.deepEqual(users(config('compose.selfhost.yaml', env, '--profile', '*')).map(mount), Array(3).fill('volume documents'));

  // Every setting the template offers has to arrive.
  const names = [...template.matchAll(/^# (DOCUMENT_STORAGE|S3_\w+)=/gm)].map((m) => m[1]);
  assert.equal(names.length, 6);
  writeFileSync(env, `${template}\nDOCUMENTS_DIR=/mnt/nas\n${names.map((name) => `${name}=test-${name}`).join('\n')}\n`);
  for (const service of users(config('compose.selfhost.yaml', env, '--profile', '*'))) {
    assert.equal(mount(service), 'bind /mnt/nas');
    for (const name of names) assert.equal(service.environment[name], `test-${name}`);
  }
});

test('the administrator and owner logins never reach the API', (t) => {
  const { root, env } = folder(t);
  setup(root);
  const secret = (key) => new RegExp(`^${key}=(.+)$`, 'm').exec(readFileSync(env, 'utf8'))[1];
  const { services } = config('compose.selfhost.yaml', env, '--profile', '*');

  const holders = (key) => Object.keys(services)
    .filter((name) => JSON.stringify(services[name]).includes(secret(key))).sort();
  assert.deepEqual(holders('POSTGRES_PASSWORD'), ['db-roles', 'postgres']);
  assert.deepEqual(holders('DB_OWNER_PASSWORD'), ['db-roles', 'db-upgrade', 'files-move']);
  assert.deepEqual(holders('DB_RUNTIME_PASSWORD'), ['api', 'db-roles', 'invite']);
  for (const job of ['db-upgrade', 'files-check'])
    assert.equal(services.api.depends_on[job].condition, 'service_completed_successfully');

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

test('the Coolify file is the same installation, except for what Coolify does itself', (t) => {
  const { root, env } = folder(t);
  const [postgres, owner, runtime, auth, fints] = ['1', '2', '3', '4', '5'].map((digit) => digit.repeat(64));
  const url = 'https://buch.example.de';
  // The same secrets under the names of both files, and one value for every option.
  const options = [...new Set([...readFileSync(new URL('compose.coolify.yaml', repo), 'utf8').matchAll(/\$\{([A-Z0-9_]+):-/g)].map((m) => m[1]))]
    .filter((key) => key !== 'ERIC_DIR').map((key) => `${key}=own-${key}`);
  writeFileSync(env, [
    `POSTGRES_PASSWORD=${postgres}`, `SERVICE_HEX_64_POSTGRES=${postgres}`,
    `DB_OWNER_PASSWORD=${owner}`, `SERVICE_HEX_64_OWNER=${owner}`,
    `DB_RUNTIME_PASSWORD=${runtime}`, `SERVICE_HEX_64_RUNTIME=${runtime}`,
    `BETTER_AUTH_SECRET=${auth}`, `SERVICE_HEX_64_AUTH=${auth}`,
    `FINTS_CREDENTIALS_KEY=${fints}`, `SERVICE_REALBASE64_32_FINTS=${fints}`,
    `OPENFIBU_URL=${url}`, `SERVICE_URL_WEB=${url}`, ...options,
  ].join('\n'));
  const selfhost = config('compose.selfhost.yaml', env, '-p', 'openfibu');
  const coolify = config('compose.coolify.yaml', env, '-p', 'openfibu');

  // Everything that may differ. Anything else belongs in both files.
  delete selfhost.services.updater;
  delete selfhost.networks.updates;
  delete selfhost.services.api.networks.updates;
  delete selfhost.services.api.environment.UPDATER_URL;
  delete selfhost.services.web.ports;
  // Coolify installs new versions, so here the updater only knows how to ask.
  const { updater } = coolify.services;
  assert.deepEqual(Object.keys(updater.networks), ['updates']);
  assert.deepEqual(updater.volumes.map(({ type, source }) => `${type} ${source}`), ['volume updates']);
  assert.equal(coolify.services.api.environment.UPDATER_URL, 'http://updater:3200');
  delete coolify.services.updater;
  delete coolify.networks.updates;
  delete coolify.volumes.updates;
  delete coolify.services.api.networks.updates;
  delete coolify.services.api.environment.UPDATER_URL;
  // Nothing changes the database before it is saved.
  const { 'db-backup': backup, 'db-upgrade': upgrade, postgres: database } = coolify.services;
  assert.equal(upgrade.depends_on['db-backup'].condition, 'service_completed_successfully');
  upgrade.depends_on = backup.depends_on;
  database.volumes = database.volumes.filter(({ source }) => source !== 'backups');
  delete coolify.services['db-backup'];
  delete coolify.volumes.backups;
  assert.equal(coolify.services.api.environment.OPENFIBU_PLATFORM, 'coolify');
  delete coolify.services.api.environment.OPENFIBU_PLATFORM;
  assert.ok('SERVICE_URL_WEB_3000' in coolify.services.web.environment);
  delete coolify.services.web.environment.SERVICE_URL_WEB_3000;
  for (const { services } of [selfhost, coolify])
    services['db-roles'].command = services['db-roles'].command.map((part) => part.replace(/echo '[^']+'/, 'echo'));
  assert.deepEqual(coolify, selfhost);
});

test('without a token from Coolify the button is not offered', (t) => {
  const { env } = folder(t);
  const values = ['HEX_64_POSTGRES', 'HEX_64_OWNER', 'HEX_64_RUNTIME', 'HEX_64_AUTH', 'REALBASE64_32_FINTS', 'URL_WEB']
    .map((name) => `SERVICE_${name}=x`).join('\n');
  for (const [token, url] of [['', ''], ['secret', 'http://updater:3200']]) {
    writeFileSync(env, `${values}\nUPDATE_TOKEN=${token}\n`);
    for (const file of ['compose.coolify.yaml', 'docker-compose.yaml'])
      assert.equal(config(file, env).services.api.environment.UPDATER_URL, url, file);
  }
});

test('the Coolify file avoids what Coolify misreads', () => {
  const text = readFileSync(new URL('compose.coolify.yaml', repo), 'utf8');
  // Coolify takes the text after :? for the value, a public "secret".
  assert.doesNotMatch(text, /:\?/);
  // It resolves $ in its own way and refuses an empty command.
  assert.doesNotMatch(text, /\$\$|command: \[\]/);
  for (const [, name] of text.matchAll(/\$\{([A-Z0-9_]*(?:HEX|BASE64)[A-Z0-9_]*)/g))
    assert.match(name, /^SERVICE_(?:HEX_64|REALBASE64_32)_[A-Z]+$/);
});
