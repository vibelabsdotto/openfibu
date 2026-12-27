import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import test from 'node:test';
import { coolify, createUpdater, install, listen, newer, runUpdate, statusFile } from './updater.mjs';

const OLD = 'image: openfibu-api:1.0.0\n';
const NEW = 'image: openfibu-api:1.1.0\n';

/** An installation of 1.0.0 and the files of release 1.1.0. */
function installation(t) {
  const base = mkdtempSync(join(tmpdir(), 'openfibu-update-'));
  t.after(() => rmSync(base, { recursive: true }));
  const [root, source] = ['installation', 'release'].map((name) => join(base, name));
  for (const [path, text] of [[root, OLD], [source, NEW]]) {
    mkdirSync(path);
    writeFileSync(join(path, 'compose.selfhost.yaml'), text);
  }
  writeFileSync(join(root, '.env'), 'POSTGRES_PASSWORD=mine\n');
  return { root, source, compose: () => readFileSync(join(root, 'compose.selfhost.yaml'), 'utf8') };
}

/** Stands in for Docker: notes every command, fails where a test says so. */
function fakeDocker({ fail = () => false, webStarted = false, compose }) {
  const calls = [];
  let created = false;
  const run = async (args, { output } = {}) => {
    const line = args.join(' ');
    calls.push(line);
    if (line.startsWith('compose up') && compose() === NEW) created = true;
    if (fail(line, compose())) throw new Error(`failed: ${line}`);
    if (line.includes('pg_dump')) writeFileSync(output, 'dump');
    if (line.includes('--list')) return '1; TABLE DATA public bookings\n';
    if (line.startsWith('compose ps')) return created ? 'new-web\n' : 'old-web\n';
    if (line.startsWith('inspect')) return webStarted ? '2026-12-27T10:00:00Z\n' : '0001-01-01T00:00:00Z\n';
    return '';
  };
  return { run, calls, at: (text) => calls.findIndex((line) => line.includes(text)) };
}

test('only a later x.y.z counts as newer', () => {
  for (const [a, b] of [['1.10.0', '1.9.9'], ['2.0.0', '1.9.9'], ['v1.0.1', '1.0.0']]) assert.ok(newer(a, b), `${a} > ${b}`);
  for (const [a, b] of [['1.0.0', '1.0.0'], ['1.9.9', '1.10.0'], ['1.1.0-rc.1', '1.0.0'], [undefined, '1.0.0'], ['1.0.0', undefined]])
    assert.ok(!newer(a, b), `${a} <= ${b}`);
});

test('an update stops the writers, saves the database and only then changes anything', async (t) => {
  const { root, source, compose } = installation(t);
  const docker = fakeDocker({ compose });
  const result = await runUpdate({ root, source, from: '1.0.0', to: '1.1.0', run: docker.run });

  assert.equal(result.state, 'done');
  assert.equal(compose(), NEW);
  const order = ['pull', 'stop web api', 'pg_dump', 'pg_restore --list', 'up --detach --wait'].map(docker.at);
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
  assert.ok(!order.includes(-1));
  assert.equal(docker.at('openfibu_restore'), -1);

  const saved = join(root, result.backup);
  assert.deepEqual(readdirSync(saved).sort(), ['compose.selfhost.yaml', 'openfibu.dump', 'openfibu.env']);
  assert.equal(readFileSync(join(saved, 'compose.selfhost.yaml'), 'utf8'), OLD);
  // Settings the new release needs are added, existing values stay.
  assert.match(readFileSync(join(root, '.env'), 'utf8'), /^POSTGRES_PASSWORD=mine\n[^]*BETTER_AUTH_SECRET=/);
});

for (const [name, broken] of [['download', 'pull'], ['backup', 'pg_dump']]) {
  test(`a failed ${name} changes nothing and starts the old release again`, async (t) => {
    const { root, source, compose } = installation(t);
    const docker = fakeDocker({ compose, fail: (line) => line.includes(broken) });
    const result = await runUpdate({ root, source, from: '1.0.0', to: '1.1.0', run: docker.run });
    assert.deepEqual([result.state, result.reason], ['rolled_back', name]);
    assert.equal(compose(), OLD);
    assert.equal(readFileSync(join(root, '.env'), 'utf8'), 'POSTGRES_PASSWORD=mine\n');
    assert.equal(docker.at('ALTER DATABASE'), -1);
    assert.match(docker.calls.at(-1), /^compose up/);
  });
}

test('a release that does not start gives back the database and the old release', async (t) => {
  const { root, source, compose } = installation(t);
  const docker = fakeDocker({ compose, fail: (line, file) => line.startsWith('compose up') && file === NEW });
  const result = await runUpdate({ root, source, from: '1.0.0', to: '1.1.0', run: docker.run });
  assert.deepEqual([result.state, result.reason], ['rolled_back', 'start']);
  assert.equal(compose(), OLD);
  // The backup is complete in a second database before the first one gives way.
  assert.ok(docker.at('pg_restore -U postgres -d openfibu_restore') < docker.at('RENAME TO openfibu_failed'));
  assert.ok(docker.at('stop web api db-upgrade') < docker.at('openfibu_restore'));
  assert.match(docker.calls.at(-1), /^compose up/);
});

test('nothing is taken back once people could work with the new release', async (t) => {
  const { root, source, compose } = installation(t);
  const docker = fakeDocker({ compose, webStarted: true, fail: (line, file) => line.startsWith('compose up') && file === NEW });
  const result = await runUpdate({ root, source, from: '1.0.0', to: '1.1.0', run: docker.run });
  assert.deepEqual([result.state, result.reason], ['failed', 'unhealthy']);
  assert.equal(compose(), NEW);
  assert.equal(docker.at('RENAME'), -1);
});

test('a failed restore leaves the old database in place and names the backup', async (t) => {
  const { root, source, compose } = installation(t);
  const docker = fakeDocker({
    compose,
    fail: (line, file) => (line.startsWith('compose up') && file === NEW) || line.includes('--exit-on-error'),
  });
  const result = await runUpdate({ root, source, from: '1.0.0', to: '1.1.0', run: docker.run });
  assert.deepEqual([result.state, result.reason], ['failed', 'restore']);
  assert.equal(docker.at('RENAME'), -1);
  assert.ok(existsSync(join(root, result.backup, 'openfibu.dump')));
});

test('outside of an installation an update says so and touches nothing', async (t) => {
  const { root, source } = installation(t);
  rmSync(join(root, 'compose.selfhost.yaml'));
  const said = t.mock.method(console, 'error', () => {});
  const docker = fakeDocker({});
  const result = await runUpdate({ root, source, from: '1.0.0', to: '1.1.0', run: docker.run });
  assert.deepEqual([result.state, result.reason], ['rolled_back', 'folder']);
  assert.deepEqual(docker.calls, []);
  assert.match(said.mock.calls[0].arguments[0], /fehlt die Datei compose\.selfhost\.yaml/);
  assert.match(readFileSync(join(root, '.update', 'update.log'), 'utf8'), /fehlt die Datei compose\.selfhost\.yaml/);
});

const release = { version: '1.1.0', url: 'https://example.com', published_at: '2026-12-27T00:00:00Z' };
const mounts = JSON.stringify([
  { Destination: '/openfibu', Source: '/srv/openfibu' },
  { Destination: '/var/run/docker.sock', Source: '/run/docker.sock' },
]);

test('the API can only install the latest release, once at a time', async (t) => {
  const { root } = installation(t);
  const started = [];
  let job = false;
  const updater = createUpdater({
    root, current: '1.0.0', release: async () => release,
    run: async (args) => {
      if (args[0] === 'inspect' && args.length === 2 && !job) throw new Error('no such container');
      if (args[0] === 'run') { started.push(args); job = true; }
      return mounts;
    },
  });
  const server = await listen(updater, 0);
  t.after(() => server.close());
  const ask = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, body: body && JSON.stringify(body) });
    return [response.status, await response.json()];
  };

  assert.deepEqual(await ask('POST', '/update', { version: '1.1.0' }), [409, { error: 'update_changed' }]);
  assert.equal((await ask('POST', '/check'))[1].update_available, true);
  assert.deepEqual(await ask('POST', '/update', { version: '9.9.9' }), [409, { error: 'update_changed' }]);
  assert.deepEqual(await ask('POST', '/update', {}), [409, { error: 'update_changed' }]);
  const [code, { update }] = await ask('POST', '/update', { version: '1.1.0' });
  assert.deepEqual([code, update.state, update.step], [200, 'running', 'download']);
  assert.deepEqual(await ask('POST', '/update', { version: '1.1.0' }), [409, { error: 'update_running' }]);
  assert.equal((await ask('GET', '/other'))[0], 404);

  assert.equal(started.length, 1);
  const line = started[0].join(' ');
  assert.match(line, /--name openfibu-update /);
  assert.match(line, /source=\/srv\/openfibu,target=\/srv\/openfibu --workdir \/srv\/openfibu /);
  assert.match(line, /ghcr\.io\/vibelabsdotto\/openfibu-updater:1\.1\.0 run 1\.0\.0$/);

  // The computer went down in the middle of it.
  job = false;
  assert.deepEqual((await updater.read()).update.reason, 'interrupted');
});

/** Stands in for Coolify: one address starts everything, each deployment has a state. */
async function fakeCoolify(t, ids) {
  const asked = [];
  const states = Object.fromEntries(ids.map((id) => [id, 'in_progress']));
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const answer = (code, body) => res.writeHead(code).end(JSON.stringify(body));
    if (req.headers.authorization !== 'Bearer secret') return answer(401, { message: 'Unauthenticated.' });
    if (req.url.startsWith('/api/v1/deploy?')) return answer(200, { deployments: ids.length ? ids.map((deployment_uuid) => ({ deployment_uuid })) : [{ deployment_uuid: null }] });
    return answer(200, { status: states[req.url.split('/').at(-1)] });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const webhook = `http://127.0.0.1:${server.address().port}/api/v1/deploy?uuid=api,web&force=false`;
  return { asked, states, platform: (token = 'secret') => coolify({ webhook, token }) };
}
const noDocker = async (args) => assert.fail(`docker ${args.join(' ')}`);
async function clicked(updater) {
  await updater.check();
  await updater.start('1.1.0');
  for (let at = 0; at < 100; at++) {
    const { update } = await updater.read();
    if (update.state !== 'running') return update;
    await new Promise((done) => setTimeout(done, 5));
  }
  return (await updater.read()).update;
}

test('in Coolify an update is done when every deployment ended and the new release answers', async (t) => {
  const { root } = installation(t);
  const { asked, states, platform } = await fakeCoolify(t, ['a1', 'w1']);
  const options = { root, release: async () => release, run: noDocker, platform: platform() };
  const old = createUpdater({ ...options, current: '1.0.0' });
  const update = await clicked(old);
  assert.deepEqual([update.state, update.step, 'deployments' in update], ['running', 'install', false]);
  assert.deepEqual(asked.filter((line) => line.startsWith('POST')), ['POST /api/v1/deploy?uuid=api,web&force=false']);
  await assert.rejects(old.start('1.1.0'), { code: 'update_running' });

  // Coolify replaced this container, the web app is still on its way.
  const next = createUpdater({ ...options, current: '1.1.0' });
  states.a1 = 'finished';
  assert.equal((await next.read()).update.state, 'running');
  states.w1 = 'finished';
  // The old release never reports success, however well Coolify is doing.
  assert.equal((await old.read()).update.state, 'running');
  assert.equal((await next.read()).update.state, 'done');
  assert.ok((await next.read()).update.finished_at);
});

test('a service in Coolify has no deployment, so the new release is the proof', async (t) => {
  const { root } = installation(t);
  const { platform } = await fakeCoolify(t, []);
  const options = { root, release: async () => release, run: noDocker, platform: platform() };
  assert.equal((await clicked(createUpdater({ ...options, current: '1.0.0' }))).state, 'running');
  assert.equal((await createUpdater({ ...options, current: '1.1.0' }).read()).update.state, 'done');
});

test('a failed or lost update in Coolify ends and can be repeated', async (t) => {
  const { root } = installation(t);
  const { states, platform } = await fakeCoolify(t, ['a1']);
  t.mock.method(console, 'error', () => {});
  const options = { root, current: '1.0.0', release: async () => release, run: noDocker };

  // A wrong token: Coolify did nothing.
  const refusedUpdate = await clicked(createUpdater({ ...options, platform: platform('wrong') }));
  assert.deepEqual([refusedUpdate.state, refusedUpdate.reason], ['rolled_back', 'webhook']);

  const updater = createUpdater({ ...options, platform: platform() });
  await clicked(updater);
  states.a1 = 'failed';
  const failed = (await updater.read()).update;
  assert.deepEqual([failed.state, failed.reason], ['failed', 'coolify']);

  states.a1 = 'in_progress';
  assert.equal((await clicked(updater)).state, 'running');
  // Coolify is away for a moment, which says nothing about the update.
  const away = createUpdater({ ...options, platform: platform('wrong') });
  assert.equal((await away.read()).update.state, 'running');
  const status = statusFile(root);
  status.write({ ...status.read(), started_at: new Date(Date.now() - 21 * 60 * 1000).toISOString() });
  assert.equal((await away.read()).update.reason, 'coolify');
});

test('setup writes the compose file once and never replaces it', (t) => {
  const { root, source, compose } = installation(t);
  assert.deepEqual(install(root, source), { first: false, created: false });
  assert.equal(compose(), OLD);
  rmSync(join(root, 'compose.selfhost.yaml'));
  assert.equal(install(root, source).created, true);
  assert.equal(compose(), NEW);
  assert.equal(statusFile(root).read(), null);
});
