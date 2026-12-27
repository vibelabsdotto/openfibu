import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUpdater, install, listen, locate, newer, runUpdate, statusFile } from './updater.mjs';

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

const services = {
  'db-upgrade': { image: 'ghcr.io/vibelabsdotto/openfibu-api:1.0.0', environment: { MIGRATION_DATABASE_URL: 'postgresql://openfibu_owner:x@postgres:5432/openfibu' } },
};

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
    if (line.startsWith('compose config')) return JSON.stringify({ services });
    if (line.includes('POSTGRES_USER')) return 'postgres\n';
    if (line.includes('--create')) return 'CREATE DATABASE openfibu;\nREVOKE CONNECT ON DATABASE openfibu FROM PUBLIC;\n';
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
  test(`a failed ${name} changes nothing, and what was stopped starts again`, async (t) => {
    const { root, source, compose } = installation(t);
    const docker = fakeDocker({ compose, fail: (line) => line.includes(broken) });
    const result = await runUpdate({ root, source, from: '1.0.0', to: '1.1.0', run: docker.run });
    assert.deepEqual([result.state, result.reason], ['rolled_back', name]);
    assert.equal(compose(), OLD);
    assert.equal(readFileSync(join(root, '.env'), 'utf8'), 'POSTGRES_PASSWORD=mine\n');
    assert.equal(docker.at('ALTER DATABASE'), -1);
    assert.deepEqual([docker.at('compose stop') > 0, docker.calls.at(-1).startsWith('compose up')], Array(2).fill(name === 'backup'));
  });
}

test('a release that does not start gives back the database and the old release', async (t) => {
  const { root, source, compose } = installation(t);
  const docker = fakeDocker({ compose, fail: (line, file) => line.startsWith('compose up') && file === NEW });
  const result = await runUpdate({ root, source, from: '1.0.0', to: '1.1.0', run: docker.run });
  assert.deepEqual([result.state, result.reason], ['rolled_back', 'start']);
  assert.equal(compose(), OLD);
  // The backup is complete in a second database before the first one gives way.
  assert.ok(docker.at('pg_restore -U postgres -d openfibu_restore') < docker.at('RENAME TO "openfibu_failed"'));
  assert.ok(docker.at('stop web api db-upgrade') < docker.at('openfibu_restore'));
  // A new database lets everybody connect, the old one may not have.
  assert.match(docker.calls.find((line) => line.includes('RENAME')), /RENAME TO "openfibu" -c REVOKE CONNECT ON DATABASE openfibu FROM PUBLIC; -c DROP DATABASE/);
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
const SOCKET = { Destination: '/var/run/docker.sock', Source: '/run/docker.sock' };
const label = (name) => `com.docker.compose.${name}`;
/** What Docker says about the container of the updater. */
const container = ({ mounts, image = 'ghcr.io/vibelabsdotto/openfibu-updater:latest', ...labels }) => JSON.stringify([{
  Image: 'sha256:updater', Mounts: mounts,
  Config: { Image: image, Labels: Object.fromEntries(Object.entries(labels).map(([name, value]) => [label(name), value])) },
}]);
const normal = container({
  mounts: [{ Type: 'bind', Destination: '/openfibu', Source: '/srv/openfibu' }, SOCKET],
  'project.config_files': '/srv/openfibu/compose.selfhost.yaml,/srv/openfibu/compose.own.yaml',
});

test('the API can only install the latest release, once at a time', async (t) => {
  const { root } = installation(t);
  const started = [];
  let job = false;
  const updater = createUpdater({
    root, current: '1.0.0', release: async () => release,
    run: async (args) => {
      if (args[1] === 'openfibu-update' && !job) throw new Error('no such container');
      if (args[0] === 'run') { started.push(args); job = true; }
      return normal;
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

/** The same three places as in Coolify: folder, compose file, values. */
const foreign = {
  mounts: [{ Type: 'volume', Name: 'abc_updates', Destination: '/openfibu', Source: '/var/lib/docker/volumes/abc_updates/_data' }, SOCKET],
  project: 'abc', 'project.working_dir': '/data/apps/abc', 'project.config_files': '/data/apps/abc/docker-compose.yaml',
};

test('an installation with a compose file of somebody else is found by what Compose wrote on it', async () => {
  const calls = [];
  const find = (extra) => locate(async (args) => {
    calls.push(args.join(' '));
    return args[0] === 'inspect' ? container({ ...foreign, ...extra }) : '';
  });
  const { job, image, command, options } = await find({ image: 'localhost:5000/openfibu-updater:latest', 'project.environment_file': '/data/apps/abc/.env' });
  assert.deepEqual([job, image, command], ['openfibu-update-abc', 'localhost:5000/openfibu-updater', ['--external']]);
  const line = options.join(' ');
  for (const part of [
    'source=/run/docker.sock,target=/var/run/docker.sock', 'type=bind,source=/data/apps/abc,target=/data/apps/abc',
    'type=volume,source=abc_updates,target=/openfibu', '--workdir /data/apps/abc', 'COMPOSE_PROJECT_NAME=abc',
    'COMPOSE_FILE=/data/apps/abc/docker-compose.yaml', 'COMPOSE_ENV_FILES=/data/apps/abc/.env',
  ]) assert.ok(line.includes(part), part);
  // Docker itself has to see the files, not only the platform that wrote them.
  assert.match(calls[1], /^run --rm .*source=\/data\/apps\/abc,.* --entrypoint ls sha256:updater \/data\/apps\/abc\/docker-compose\.yaml \/data\/apps\/abc\/\.env$/);
  assert.doesNotMatch((await find({})).options.join(' '), /COMPOSE_ENV_FILES/);
});

test('without Docker or without the files there is no button', async (t) => {
  const { root } = installation(t);
  const said = t.mock.method(console, 'error', () => {});
  for (const run of [
    async () => { throw new Error('no such container'); },
    async () => container({ ...foreign, mounts: foreign.mounts.slice(0, 1) }),
    async (args) => { if (args[0] === 'run') throw new Error('bind source path does not exist'); return container(foreign); },
  ]) {
    const updater = createUpdater({ root, current: '1.0.0', release: async () => assert.fail('asked for a release'), run });
    assert.deepEqual(await updater.read(), { available: false });
    assert.deepEqual(await updater.check(), { available: false });
    await assert.rejects(updater.start('1.1.0'), { code: 'update_changed' });
  }
  assert.equal(said.mock.callCount(), 3);
});

/** Docker with such an installation. Only the images say which release runs. */
function fakePlatform({ tag = 'latest', running = {}, fail = () => false } = {}) {
  const image = (name) => `ghcr.io/vibelabsdotto/openfibu-${name}:${tag}`;
  const environment = { SECRET: 'a$$b', SERVICE_URL_WEB_3000: null };
  const file = {
    postgres: { image: 'postgres:16-bookworm' },
    'db-upgrade': {
      image: image('api'), network_mode: 'container:db1',
      environment: { MIGRATION_DATABASE_URL: 'postgresql://books_owner@127.0.0.1:5432/books' },
    },
    api: { image: image('api'), environment }, web: { image: image('web'), environment },
  };
  const containers = Object.entries(file).map(([name, { image: Image, environment: env = {} }]) => ({
    Image: `sha256:old-${name}`,
    Config: {
      Image, Labels: { [label('service')]: name, [label('oneoff')]: 'False' },
      Env: Object.entries({ ...env, ...running }).map(([key, value]) => `${key}=${String(value).replaceAll('$$', '$')}`),
    },
  }));
  containers.push({ Image: 'x', Config: { Image: 'x', Env: [], Labels: { [label('service')]: 'api', [label('oneoff')]: 'True' } } });
  const calls = [];
  const run = async (args, { output } = {}) => {
    const line = args.join(' ').replace('compose --project-directory /data/apps/abc', 'compose');
    calls.push(line);
    if (fail(line, calls)) throw new Error(`failed: ${line}`);
    if (line.startsWith('compose config')) return JSON.stringify({ services: file });
    if (line === 'compose ps --all --quiet') return 'a\nb\n';
    if (line === 'inspect a b') return JSON.stringify(containers);
    if (line.includes('POSTGRES_USER')) return 'dba\n';
    if (line.includes('pg_dump')) writeFileSync(output, 'dump');
    if (line.includes('--list')) return '1; TABLE DATA public bookings\n';
    return '';
  };
  return { run, calls, at: (text) => calls.findIndex((line) => line.includes(text)) };
}
const outside = (root, docker) =>
  runUpdate({ root, source: '/none', project: '/data/apps/abc', external: true, from: '1.0.0', to: '1.1.0', run: docker.run });
const RETAGGED = ['db-upgrade', 'api', 'web'].map((name) => `tag sha256:old-${name} ghcr.io/vibelabsdotto/openfibu-${name === 'web' ? 'web' : 'api'}:latest`);

test('an update leaves the compose file of somebody else alone and loads only our images', async (t) => {
  const { root } = installation(t);
  for (let day = 10; day < 22; day++) mkdirSync(join(root, 'backups', `2026-01-${day}T00-00-00-0.9.0`), { recursive: true });
  const docker = fakePlatform();
  const result = await outside(root, docker);
  assert.equal(result.state, 'done');
  const order = ['compose pull --quiet db-upgrade api web', 'compose stop web api', 'exec --interactive db1 pg_dump -U dba -Fc books', 'compose up --detach --wait'].map(docker.at);
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
  assert.ok(!order.includes(-1));
  assert.equal(docker.at('tag '), -1);
  assert.deepEqual(readdirSync(join(root, result.backup)), ['openfibu.dump']);
  assert.equal(readdirSync(join(root, 'backups')).length, 10);
});

test('there the way back is the old image with the old database', async (t) => {
  const { root } = installation(t);
  const up = (line) => line.startsWith('compose up');
  const docker = fakePlatform({ fail: (line, calls) => up(line) && calls.filter(up).length === 1 });
  const result = await outside(root, docker);
  assert.deepEqual([result.state, result.reason], ['rolled_back', 'start']);
  assert.ok(docker.at('CREATE DATABASE "books_restore" OWNER "books_owner"') > 0);
  assert.ok(docker.at('RENAME TO "books"') < docker.at('tag '));
  assert.deepEqual(docker.calls.slice(-4), [...RETAGGED, 'compose up --detach --wait']);
});

for (const [name, options, reason] of [
  ['a fixed version in the compose file', { tag: '1.0.0' }, 'pinned'],
  ['settings the compose file does not have', { running: { SECRET: 'other' } }, 'settings'],
  ['a failed download', { fail: (line) => line.startsWith('compose pull') }, 'download'],
]) {
  test(`${name} stops nothing there`, async (t) => {
    const { root } = installation(t);
    const docker = fakePlatform(options);
    const result = await outside(root, docker);
    assert.deepEqual([result.state, result.reason], ['rolled_back', reason]);
    for (const never of ['compose stop', 'compose up', 'pg_dump']) assert.equal(docker.at(never), -1, never);
    // Half a download would otherwise start two releases side by side next time.
    assert.deepEqual(docker.calls.filter((line) => line.startsWith('tag ')), reason === 'download' ? RETAGGED : []);
    // Which value differs may be written down, the value itself may not.
    assert.doesNotMatch(readFileSync(join(root, '.update', 'update.log'), 'utf8'), /a\$b/);
  });
}

test('setup writes the compose file once and never replaces it', (t) => {
  const { root, source, compose } = installation(t);
  assert.deepEqual(install(root, source), { first: false, created: false });
  assert.equal(compose(), OLD);
  rmSync(join(root, 'compose.selfhost.yaml'));
  assert.equal(install(root, source).created, true);
  assert.equal(compose(), NEW);
  assert.equal(statusFile(root).read(), null);
});
