// The only part of OpenFibu with access to Docker, see docs/SELF-HOSTING.md.
// It belongs to exactly one release and carries the compose file of that release.
// Where Coolify or somebody else owns the compose file, that file stays as it is.
//
//   setup    writes .env and the compose file of a new installation
//   serve    answers the API on the private network "updates"
//   run      does one update, in a container of the new release
//   request  starts the update from a terminal: docker compose exec updater update
import { spawn } from 'node:child_process';
import {
  appendFileSync, chownSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync,
  readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setup } from './setup.mjs';

const IMAGE = 'ghcr.io/vibelabsdotto/openfibu-updater';
const OURS = /\/openfibu-(api|web|updater)(?=[:@]|$)/;
const RELEASE_URL = 'https://api.github.com/repos/vibelabsdotto/openfibu/releases/latest';
const COMPOSE_FILE = 'compose.selfhost.yaml';
const JOB = 'openfibu-update';
const PORT = 3200;
const CHECK_EVERY = 12 * 60 * 60 * 1000;
/** Copies in a volume are easily forgotten, so only the latest ones stay there. */
const KEPT_BACKUPS = 10;

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** Runs docker and returns its output. Input and output can be open files. */
export function docker(args, { cwd, input = 'ignore', output = 'pipe', log } = {}) {
  return new Promise((done, fail) => {
    const child = spawn('docker', args, { cwd, stdio: [input, output, 'pipe'] });
    let text = '';
    let errors = '';
    child.stdout?.on('data', (data) => { text += data; });
    child.stderr.on('data', (data) => {
      errors = (errors + data).slice(-4000);
      log?.(String(data));
    });
    child.on('error', fail);
    child.on('close', (code) => {
      if (code === 0) done(text);
      else fail(new Error(`docker ${args.slice(0, 2).join(' ')} (${code}): ${errors.trim()}`));
    });
  });
}

/** "docker compose config" writes every dollar sign of a value twice. */
const plain = (value) => String(value).replaceAll('$$', '$');

const parts = (version) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '')?.slice(1).map(Number);
/** Whether `a` is a later release than `b`. Anything but x.y.z never is. */
export function newer(a, b) {
  const [left, right] = [parts(a), parts(b)];
  if (!left || !right) return false;
  const at = left.findIndex((part, index) => part !== right[index]);
  return at >= 0 && left[at] > right[at];
}

/** Files of the installation belong to whoever owns its folder, not to root. */
function own(root, path) {
  const { uid, gid } = statSync(root);
  if (process.getuid?.() === 0) chownSync(path, uid, gid);
}
function replaceFile(root, path, text, mode = 0o644) {
  writeFileSync(`${path}.new`, text, { mode });
  own(root, `${path}.new`);
  renameSync(`${path}.new`, path);
}
function folder(root, path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  own(root, path);
  return path;
}

/** The last update, kept in the folder of the installation: the job writes it,
 * and the updater of the old and the new release read it. */
export function statusFile(root) {
  const path = join(root, '.update', 'status.json');
  return {
    read: () => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null),
    write(status) {
      folder(root, dirname(path));
      replaceFile(root, path, JSON.stringify(status));
      return status;
    },
  };
}

/** Writes what a new installation needs. An existing one stays as it is:
 * a newer compose file without a backup would skip the update below. */
export function install(root, source) {
  const { created: first } = setup(root);
  const target = join(root, COMPOSE_FILE);
  const known = existsSync(target);
  if (!known) replaceFile(root, target, readFileSync(join(source, COMPOSE_FILE), 'utf8'));
  return { first, created: first || !known };
}

/**
 * One update, from the running release to the one `source` belongs to.
 *
 * Our own compose file names the version, so the one of the new release takes
 * its place. An `external` one in `project` belongs to Coolify or somebody
 * else and names "latest": it stays, and only the images behind it change.
 *
 * Until then nothing has changed. After that a failure brings back the old
 * file or images and the database of the backup, but only when the new web app
 * never started: nobody can have entered anything since.
 */
export async function runUpdate({ root, source, project = root, external = false, from, to, run = docker, now = () => new Date() }) {
  const status = statusFile(root);
  const logPath = join(folder(root, join(root, '.update')), 'update.log');
  const log = (text) => appendFileSync(logPath, text.endsWith('\n') ? text : `${text}\n`);
  const compose = (args, options) =>
    run(['compose', ...(external ? ['--project-directory', project] : []), ...args], { cwd: project, log, ...options });
  const web = async () => (await compose(['ps', '--all', '--quiet', 'web'])).trim();

  const started_at = now().toISOString();
  const report = (more) => status.write({ from, to, started_at, ...more });
  const step = (name) => {
    log(`\n== ${now().toISOString()} ${name}`);
    report({ state: 'running', step: name });
  };
  const finish = (state, reason) => {
    log(`\n== ${now().toISOString()} ${state}${reason ? ` (${reason})` : ''}`);
    return report({ state, ...(reason && { reason }), ...(saved && { backup: saved.name }), finished_at: now().toISOString() });
  };
  const withFile = async (path, flags, use) => {
    const file = openSync(path, flags, 0o600);
    try {
      return await use(file);
    } finally {
      closeSync(file);
    }
  };

  writeFileSync(logPath, `OpenFibu ${from} -> ${to}\n`, { mode: 0o600 });
  own(root, logPath);
  let saved = null;
  const composePath = join(root, COMPOSE_FILE);
  if (!external && !existsSync(composePath)) {
    const text = `Hier fehlt die Datei ${COMPOSE_FILE}, es wurde nichts geändert. Ein Update geht nur im Ordner, in dem OpenFibu installiert ist.`;
    console.error(text);
    log(text);
    return finish('rolled_back', 'folder');
  }
  const oldFile = external ? null : readFileSync(composePath, 'utf8');
  /** Name and id of every image of the running release, for the way back. */
  let oldImages = [];
  let services = {};
  let database = null;
  let stopped = false;
  let swapped = false;
  let reason = 'download';
  let oldWeb = '';

  /** An external file only helps when it still describes what is running. Some
   * platforms hand over the settings without a file: they would be empty here. */
  async function downloadImages() {
    const ours = Object.keys(services).filter((name) => OURS.test(services[name].image));
    reason = 'pinned';
    if (ours.some((name) => !services[name].image.endsWith(':latest'))) throw new Error('the compose file names a fixed version');
    reason = 'settings';
    const ids = (await compose(['ps', '--all', '--quiet'])).split('\n').filter(Boolean);
    const containers = JSON.parse(await run(['inspect', ...ids]))
      .filter(({ Config: { Labels: labels } }) => labels['com.docker.compose.oneoff'] !== 'True');
    for (const { Config: { Env: env, Labels: labels } } of containers) {
      const name = labels['com.docker.compose.service'];
      const changed = Object.entries(services[name]?.environment ?? {})
        .filter(([key, value]) => value !== null && !env.includes(`${key}=${plain(value)}`)).map(([key]) => key);
      if (changed.length) throw new Error(`${name} runs with other values than the compose file has: ${changed.join(', ')}`);
    }
    reason = 'download';
    oldImages = containers.map(({ Image: id, Config: { Image: name } }) => [name, id]).filter(([name]) => OURS.test(name));
    await compose(['pull', '--quiet', ...ours]);
  }

  /** The job that upgrades the database knows where it is and who owns it. */
  async function findDatabase() {
    const { environment, network_mode = '' } = services['db-upgrade'];
    const url = new URL(plain(environment.MIGRATION_DATABASE_URL));
    const container = /^container:(.+)$/.exec(network_mode)?.[1];
    const exec = (args, options) => (container
      ? run(['exec', '--interactive', container, ...args], { log, ...options })
      : compose(['exec', '-T', 'postgres', ...args], options));
    const admin = (await exec(['sh', '-c', 'echo "${POSTGRES_USER:-postgres}"'])).trim();
    const psql = (...sql) => exec(['psql', '-U', admin, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', ...sql.flatMap((text) => ['-c', text])]);
    return { name: url.pathname.slice(1), owner: url.username, admin, exec, psql };
  }

  async function backup() {
    const name = `backups/${started_at.slice(0, 19).replaceAll(':', '-')}-${from}`;
    folder(root, join(root, 'backups'));
    const path = folder(root, join(root, name));
    const dump = join(path, 'openfibu.dump');
    await withFile(dump, 'w', (file) => database.exec(['pg_dump', '-U', database.admin, '-Fc', database.name], { output: file }));
    const list = await withFile(dump, 'r', (file) => database.exec(['pg_restore', '--list'], { input: file }));
    if (!list.includes('TABLE DATA')) throw new Error('the backup holds no tables');
    for (const [file, copy] of external ? [] : [['.env', 'openfibu.env'], [COMPOSE_FILE, COMPOSE_FILE]]) {
      copyFileSync(join(root, file), join(path, copy));
      own(root, join(path, copy));
    }
    own(root, dump);
    if (external)
      for (const old of readdirSync(join(root, 'backups')).sort().slice(0, -KEPT_BACKUPS)) rmSync(join(root, 'backups', old), { recursive: true });
    return { name, dump };
  }

  /** Reads the backup into a second database first, so the data is never missing in between. */
  async function restore() {
    const { name, owner, admin, exec, psql } = database;
    await psql(`DROP DATABASE IF EXISTS "${name}_restore"`, `CREATE DATABASE "${name}_restore" OWNER "${owner}"`);
    await withFile(saved.dump, 'r', (file) =>
      exec(['pg_restore', '-U', admin, '-d', `${name}_restore`, '--exit-on-error'], { input: file }));
    // Who may connect belongs to the database itself, not to its content.
    const script = await withFile(saved.dump, 'r', (file) => exec(['pg_restore', '--create', '--schema-only', '--file', '-'], { input: file }));
    const rights = script.split('\n').filter((line) => /^(GRANT|REVOKE) .* ON DATABASE /.test(line));
    await psql(
      `DROP DATABASE IF EXISTS "${name}_failed"`,
      `SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = '${name}'`,
      `ALTER DATABASE "${name}" RENAME TO "${name}_failed"; ALTER DATABASE "${name}_restore" RENAME TO "${name}"`,
      ...rights,
      `DROP DATABASE "${name}_failed"`,
    );
  }

  try {
    step('download');
    services = JSON.parse(await compose(['config', '--format', 'json'])).services;
    if (external) await downloadImages();
    else await compose(['--env-file', '.env', '--project-directory', '.', '-f', join(source, COMPOSE_FILE), 'pull', '--quiet', '--policy', 'missing']);

    reason = 'backup';
    step('backup');
    database = await findDatabase();
    oldWeb = await web();
    stopped = true;
    await compose(['stop', 'web', 'api']);
    saved = await backup();

    reason = 'start';
    step('install');
    swapped = true;
    if (!external) {
      setup(root);
      replaceFile(root, composePath, readFileSync(join(source, COMPOSE_FILE), 'utf8'));
    }
    await compose(['up', '--detach', '--wait']);
    return finish('done');
  } catch (error) {
    log(String(error?.message ?? error));
  }

  try {
    if (swapped) {
      const jobs = ['db-upgrade', 'files-check', 'api'].filter((name) => name in services);
      log(await compose(['logs', '--no-color', '--tail', '80', ...jobs]).catch(String));
      const id = await web();
      const startedAt = id && id !== oldWeb ? (await run(['inspect', '--format', '{{.State.StartedAt}}', id])).trim() : '';
      if (startedAt && !startedAt.startsWith('0001-')) return finish('failed', 'unhealthy');
      step('restore');
      await compose(['stop', 'web', 'api', 'db-upgrade']);
      await restore();
      if (!external) replaceFile(root, composePath, oldFile);
    }
    // Also after a failed download, or the next start would mix two releases.
    for (const [name, id] of oldImages) await run(['tag', id, name]);
    if (stopped) await compose(['up', '--detach', '--wait']);
    return finish('rolled_back', reason);
  } catch (error) {
    log(String(error?.message ?? error));
    return finish('failed', 'restore');
  }
}

const refused = (code) => Object.assign(new Error(code), { code });

/**
 * Where this installation lies. Compose writes it on every container it starts,
 * no matter who called it. Fails where the files are out of reach for Docker,
 * as in Portainer, which keeps them in a volume of its own.
 */
export async function locate(run = docker) {
  const [{ Image: id, Config: { Image: image, Labels: labels }, Mounts: mounts }] = JSON.parse(await run(['inspect', hostname()]));
  const label = (name) => labels[`com.docker.compose.project${name}`] ?? '';
  const mounted = (target) => mounts.find((mount) => mount.Destination === target);
  const bind = (source, target = source) => ['--mount', `type=bind,source=${source},target=${target}`];
  const socket = mounted('/var/run/docker.sock');
  const state = mounted('/openfibu');
  if (!socket) throw new Error('no access to Docker');
  const files = label('.config_files').split(',');

  if (files.some((file) => file.endsWith(COMPOSE_FILE))) {
    // Same path inside and outside keeps relative paths in .env and in own
    // compose files valid. A Windows path has no counterpart in here.
    const inside = state.Source.startsWith('/') ? state.Source : '/openfibu';
    return {
      job: JOB, image: IMAGE, command: [],
      options: [...bind(socket.Source, '/var/run/docker.sock'), ...bind(state.Source, inside), '--workdir', inside, '--env', `OPENFIBU_DIR=${state.Source}`],
    };
  }

  const values = label('.environment_file').split(',').filter(Boolean);
  const folders = [...new Set([label('.working_dir'), ...[...files, ...values].map((file) => dirname(file))])].flatMap((path) => bind(path));
  await run(['run', '--rm', '--network', 'none', '--security-opt', 'label=disable', ...folders, '--entrypoint', 'ls', id, ...files, ...values]);
  return {
    job: `${JOB}-${label('')}`, image: image.replace(/:[^:/]*$/, ''), command: ['--external'],
    options: [
      ...bind(socket.Source, '/var/run/docker.sock'), ...folders,
      '--mount', `type=${state.Type},source=${state.Name ?? state.Source},target=/openfibu`,
      '--workdir', label('.working_dir'),
      '--env', `COMPOSE_PROJECT_NAME=${label('')}`, '--env', `COMPOSE_FILE=${files.join(':')}`,
      ...(values.length ? ['--env', `COMPOSE_ENV_FILES=${values.join(',')}`] : []),
    ],
  };
}

/** What the API may ask for: read, look for a release, install exactly the
 * latest one. It names a version only to confirm what the person has seen. */
export function createUpdater({ root, current, run = docker, release = fetchRelease }) {
  const status = statusFile(root);
  let place = null;
  let latest = null;
  let checked_at = null;
  let starting = false;

  const jobExists = () => run(['inspect', place.job]).then(() => true, () => false);

  async function lastUpdate() {
    const running = (update) => update?.state === 'running';
    if (!running(status.read()) || starting) return status.read();
    if (await jobExists()) return status.read();
    // The job writes its result before it ends, so read once more.
    const update = status.read();
    if (!running(update)) return update;
    return status.write({ ...update, state: 'failed', reason: 'interrupted', finished_at: new Date().toISOString() });
  }

  /** Without a place there is no button, and the settings name another way. */
  async function read() {
    if (!place) return { available: false };
    return { current, latest, update_available: newer(latest?.version, current), checked_at, update: await lastUpdate() };
  }

  async function check() {
    place ??= await locate(run).catch((error) => console.error(`Kein Update per Klick: ${error.message}`)) ?? null;
    if (!place) return read();
    latest = await release();
    checked_at = new Date().toISOString();
    return read();
  }

  /** The new release does its own update. Its container is no part of the
   * installation, so it survives the restart of everything else. */
  async function launch(to) {
    await run([
      'run', '--detach', '--rm', '--name', place.job, '--security-opt', 'label=disable',
      ...place.options, `${place.image}:${to}`, 'run', current, ...place.command,
    ]);
  }

  async function start(version) {
    if (!place || !latest || version !== latest.version || !newer(version, current)) throw refused('update_changed');
    if (starting || (await lastUpdate())?.state === 'running') throw refused('update_running');
    starting = true;
    const begun = { from: current, to: version, started_at: new Date().toISOString() };
    status.write({ ...begun, state: 'running', step: 'download' });
    launch(version)
      .catch((error) => {
        console.error(error.message);
        status.write({ ...begun, state: 'rolled_back', reason: 'download', finished_at: new Date().toISOString() });
      })
      .finally(() => { starting = false; });
    return read();
  }

  return { read, check, start };
}

async function fetchRelease() {
  const response = await fetch(process.env.OPENFIBU_RELEASE_URL || RELEASE_URL, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'openfibu-updater' },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`release check: ${response.status}`);
  const { tag_name, html_url, published_at } = await response.json();
  if (!parts(tag_name)) return null;
  return { version: tag_name.replace(/^v/, ''), url: String(html_url), published_at: String(published_at) };
}

export function listen(updater, port = PORT) {
  const routes = {
    'GET /': () => updater.read(),
    'POST /check': () => updater.check(),
    'POST /update': (body) => updater.start(body.version),
  };
  const server = createServer(async (req, res) => {
    const answer = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const route = routes[`${req.method} ${req.url}`];
    if (!route) return answer(404, { error: 'not_found' });
    try {
      let text = '';
      for await (const part of req) if ((text += part).length > 1000) return answer(413, { error: 'payload_too_large' });
      answer(200, await route(text ? JSON.parse(text) : {}));
    } catch (error) {
      if (error.code === 'update_running' || error.code === 'update_changed') return answer(409, { error: error.code });
      console.error(error.message);
      answer(502, { error: 'updater_failed' });
    }
  });
  return new Promise((done) => server.listen(port, () => done(server)));
}

async function serve() {
  // The first process of a container ignores SIGTERM unless it handles it. An
  // update runs in a container of its own, so there is nothing to wait for.
  process.once('SIGTERM', () => process.exit(0));
  const updater = createUpdater({ root: '/openfibu', current: process.env.OPENFIBU_VERSION });
  await listen(updater);
  const look = () => updater.check().catch((error) => console.error(error.message));
  await look();
  setInterval(look, CHECK_EVERY);
}

const STEPS = {
  download: 'Die neue Version wird geladen.',
  backup: 'Die Datenbank wird gesichert.',
  install: 'Die neue Version startet.',
  restore: 'Die vorherige Version wird wiederhergestellt.',
};

async function request() {
  const ask = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, ...(body && { body: JSON.stringify(body) }) });
    const answer = await response.json();
    if (!response.ok) throw refused(answer.error);
    return answer;
  };
  const { available = true, current, latest, update_available } = await ask('POST', '/check');
  if (!available) return console.log('Hier geht kein Update per Klick. Andere Wege: https://openfibu.io/docs/aktualisieren#andere-umgebungen');
  if (!update_available) return console.log(`OpenFibu ${current} ist aktuell.`);
  console.log(`OpenFibu ${current} wird auf ${latest.version} aktualisiert.`);
  await ask('POST', '/update', { version: latest.version });
  for (let shown = ''; ; await wait(1000)) {
    const { update } = await ask('GET', '/');
    if (update.state !== 'running') {
      console.log(update.state === 'done' ? 'Fertig.' : `Nicht geklappt (${update.reason}). Details stehen in .update/update.log.`);
      process.exitCode = update.state === 'done' ? 0 : 1;
      return;
    }
    if (update.step !== shown) console.log(STEPS[(shown = update.step)]);
    // The updater itself is replaced here, and this command ends with it.
    if (shown === 'install') return console.log('In ein bis zwei Minuten ist OpenFibu wieder da. Das Ergebnis steht unter Einstellungen, Updates.');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const source = dirname(fileURLToPath(import.meta.url));
  const [command, from, kind] = process.argv.slice(2);
  if (command === 'serve') await serve();
  else if (command === 'request') await request();
  else if (command === 'setup') {
    const { first, created } = install('/openfibu', source);
    console.log(created ? 'Eingerichtet. Deine Zugangsdaten stehen in der Datei .env.' : 'Schon eingerichtet. Es wurde nichts geändert.');
    // Without access to Docker this cannot see another installation, so it asks.
    if (first) console.log('Lief OpenFibu auf diesem Rechner schon in einem anderen Ordner? Dann starte es dort und nicht hier: Dieser Ordner hat neue Passwörter, die nicht zu deinen Daten passen.');
  } else if (command === 'run' && from) {
    const external = kind === '--external';
    const project = process.cwd();
    const { state } = await runUpdate({ root: external ? '/openfibu' : project, project, external, source, from, to: process.env.OPENFIBU_VERSION });
    process.exitCode = state === 'done' ? 0 : 1;
  } else {
    console.error('setup | serve | run <version> | request');
    process.exitCode = 1;
  }
}
