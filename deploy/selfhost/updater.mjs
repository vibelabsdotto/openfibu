// The only part of OpenFibu with access to Docker, see docs/SELF-HOSTING.md.
// It belongs to exactly one release and carries the compose file of that release.
// In Coolify it has no access to Docker and asks Coolify instead.
//
//   setup    writes .env and the compose file of a new installation
//   serve    answers the API on the private network "updates"
//   run      does one update, in a container of the new release
//   request  starts the update from a terminal: docker compose exec updater update
import { spawn } from 'node:child_process';
import {
  appendFileSync, chownSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync,
  readFileSync, renameSync, statSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setup } from './setup.mjs';

const IMAGE = 'ghcr.io/vibelabsdotto/openfibu-updater';
const RELEASE_URL = 'https://api.github.com/repos/vibelabsdotto/openfibu/releases/latest';
const COMPOSE_FILE = 'compose.selfhost.yaml';
const JOB = 'openfibu-update';
const PORT = 3200;
const CHECK_EVERY = 12 * 60 * 60 * 1000;
/** Coolify needs a few minutes. After this time nothing will come any more. */
const COOLIFY_LIMIT = 20 * 60 * 1000;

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
 * Until the new compose file is in place nothing has changed. After that a
 * failure brings back the old file and the database of the backup, but only
 * when the new web app never started: nobody can have entered anything since.
 */
export async function runUpdate({ root, source, from, to, run = docker, now = () => new Date() }) {
  const status = statusFile(root);
  const logPath = join(folder(root, join(root, '.update')), 'update.log');
  const log = (text) => appendFileSync(logPath, text.endsWith('\n') ? text : `${text}\n`);
  const compose = (args, options) => run(['compose', ...args], { cwd: root, log, ...options });
  const exec = (args, options) => compose(['exec', '-T', 'postgres', ...args], options);
  const psql = (...sql) => exec(['psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', ...sql.flatMap((text) => ['-c', text])]);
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
  if (!existsSync(composePath)) {
    const text = `Hier fehlt die Datei ${COMPOSE_FILE}, es wurde nichts geändert. Ein Update geht nur im Ordner, in dem OpenFibu installiert ist. Mit Coolify geht es so: https://openfibu.io/docs/coolify`;
    console.error(text);
    log(text);
    return finish('rolled_back', 'folder');
  }
  const oldFile = readFileSync(composePath, 'utf8');
  let swapped = false;
  let reason = 'download';
  let oldWeb = '';

  async function backup() {
    const name = `backups/${started_at.slice(0, 19).replaceAll(':', '-')}-${from}`;
    folder(root, join(root, 'backups'));
    const path = folder(root, join(root, name));
    const dump = join(path, 'openfibu.dump');
    await withFile(dump, 'w', (file) => exec(['pg_dump', '-U', 'postgres', '-Fc', 'openfibu'], { output: file }));
    const list = await withFile(dump, 'r', (file) => exec(['pg_restore', '--list'], { input: file }));
    if (!list.includes('TABLE DATA')) throw new Error('the backup holds no tables');
    for (const [file, copy] of [['.env', 'openfibu.env'], [COMPOSE_FILE, COMPOSE_FILE]]) {
      copyFileSync(join(root, file), join(path, copy));
      own(root, join(path, copy));
    }
    own(root, dump);
    return { name, dump };
  }

  /** Reads the backup into a second database first, so the data is never missing in between. */
  async function restore() {
    await psql('DROP DATABASE IF EXISTS openfibu_restore', 'CREATE DATABASE openfibu_restore OWNER openfibu_owner');
    await withFile(saved.dump, 'r', (file) =>
      exec(['pg_restore', '-U', 'postgres', '-d', 'openfibu_restore', '--exit-on-error'], { input: file }));
    await psql(
      'DROP DATABASE IF EXISTS openfibu_failed',
      'ALTER DATABASE openfibu RENAME TO openfibu_failed; ALTER DATABASE openfibu_restore RENAME TO openfibu',
      'DROP DATABASE openfibu_failed',
    );
  }

  try {
    step('download');
    await compose(['--env-file', '.env', '--project-directory', '.', '-f', join(source, COMPOSE_FILE), 'pull', '--quiet', '--policy', 'missing']);

    reason = 'backup';
    step('backup');
    oldWeb = await web();
    await compose(['stop', 'web', 'api']);
    saved = await backup();

    reason = 'start';
    step('install');
    swapped = true;
    setup(root);
    replaceFile(root, composePath, readFileSync(join(source, COMPOSE_FILE), 'utf8'));
    await compose(['up', '--detach', '--wait']);
    return finish('done');
  } catch (error) {
    log(String(error?.message ?? error));
  }

  try {
    if (swapped) {
      log(await compose(['logs', '--no-color', '--tail', '80', 'db-upgrade', 'files-check', 'api']).catch(String));
      const id = await web();
      const startedAt = id && id !== oldWeb ? (await run(['inspect', '--format', '{{.State.StartedAt}}', id])).trim() : '';
      if (startedAt && !startedAt.startsWith('0001-')) return finish('failed', 'unhealthy');
      step('restore');
      await compose(['stop', 'web', 'api', 'db-upgrade']);
      await restore();
      replaceFile(root, composePath, oldFile);
    }
    await compose(['up', '--detach', '--wait']);
    return finish('rolled_back', reason);
  } catch (error) {
    log(String(error?.message ?? error));
    return finish('failed', 'restore');
  }
}

const refused = (code) => Object.assign(new Error(code), { code });

/** The way through Coolify, which loads and starts the new release itself.
 * `webhook` is the address Coolify shows as "Deploy webhook URL", `token` may
 * read and deploy there. Docker stays out of reach. */
export function coolify({ webhook, token }) {
  const ask = async (method, url, seconds) => {
    const response = await fetch(url, {
      method,
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(seconds * 1000),
    });
    if (!response.ok) throw new Error(`Coolify: ${response.status}`);
    return response.json();
  };
  return {
    /** Returns the deployments to wait for. A service in Coolify has none. */
    async deploy() {
      // For a service Coolify answers only after it has written all its files.
      const { deployments = [] } = await ask('POST', webhook, 60);
      return deployments.map(({ deployment_uuid }) => deployment_uuid).filter(Boolean);
    },
    async states(deployments) {
      return Promise.all(deployments.map(async (id) => (await ask('GET', new URL(`deployments/${id}`, webhook), 10)).status));
    },
  };
}

/** What the API may ask for: read, look for a release, install exactly the
 * latest one. It names a version only to confirm what the person has seen. */
export function createUpdater({ root, current, run = docker, release = fetchRelease, platform }) {
  const status = statusFile(root);
  let latest = null;
  let checked_at = null;
  let starting = false;

  const jobExists = () => run(['inspect', JOB]).then(() => true, () => false);

  /** This container is replaced on the way. The new one finds the update in
   * the volume, and its own version proves that the new release is there. */
  async function fromCoolify(update) {
    const states = await platform.states(update.deployments ?? []).catch((error) => {
      console.error(error.message);
      return ['unknown'];
    });
    const finish = (result) => status.write({ ...update, ...result, finished_at: new Date().toISOString() });
    if (states.every((state) => state === 'finished') && !newer(update.to, current)) return finish({ state: 'done' });
    const late = Date.now() - Date.parse(update.started_at) > COOLIFY_LIMIT;
    if (late || states.some((state) => ['failed', 'cancelled-by-user'].includes(state))) return finish({ state: 'failed', reason: 'coolify' });
    return update;
  }

  async function lastUpdate() {
    const running = (update) => update?.state === 'running';
    if (!running(status.read()) || starting) return status.read();
    if (platform) return fromCoolify(status.read());
    if (await jobExists()) return status.read();
    // The job writes its result before it ends, so read once more.
    const update = status.read();
    if (!running(update)) return update;
    return status.write({ ...update, state: 'failed', reason: 'interrupted', finished_at: new Date().toISOString() });
  }

  async function read() {
    const { deployments, ...update } = (await lastUpdate()) ?? {};
    return { current, latest, update_available: newer(latest?.version, current), checked_at, update: update.state ? update : null };
  }

  async function check() {
    latest = await release();
    checked_at = new Date().toISOString();
    return read();
  }

  /** The new release does its own update. Its container is no part of the
   * installation, so it survives the restart of everything else. */
  async function launch(to) {
    const mounts = JSON.parse(await run(['inspect', '--format', '{{json .Mounts}}', hostname()]));
    const source = (target) => mounts.find((mount) => mount.Destination === target)?.Source;
    const folderOnHost = source('/openfibu');
    // Same path inside and outside keeps relative paths in .env and in own
    // compose files valid. A Windows path has no counterpart in here.
    const inside = folderOnHost.startsWith('/') ? folderOnHost : '/openfibu';
    await run([
      'run', '--detach', '--rm', '--name', JOB, '--security-opt', 'label=disable',
      '--mount', `type=bind,source=${source('/var/run/docker.sock')},target=/var/run/docker.sock`,
      '--mount', `type=bind,source=${folderOnHost},target=${inside}`,
      '--workdir', inside, '--env', `OPENFIBU_DIR=${folderOnHost}`,
      `${IMAGE}:${to}`, 'run', current,
    ]);
  }

  async function start(version) {
    if (starting || (await lastUpdate())?.state === 'running') throw refused('update_running');
    if (!latest || version !== latest.version || !newer(version, current)) throw refused('update_changed');
    starting = true;
    const begun = { from: current, to: version, started_at: new Date().toISOString() };
    const running = { ...begun, state: 'running', step: platform ? 'install' : 'download' };
    status.write(running);
    (platform ? platform.deploy().then((deployments) => status.write({ ...running, deployments })) : launch(version))
      .catch((error) => {
        console.error(error.message);
        status.write({ ...begun, state: 'rolled_back', reason: platform ? 'webhook' : 'download', finished_at: new Date().toISOString() });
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
  const { OPENFIBU_VERSION: current, UPDATE_WEBHOOK: webhook, UPDATE_TOKEN: token } = process.env;
  const updater = createUpdater({ root: '/openfibu', current, platform: webhook && coolify({ webhook, token }) });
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
  const { current, latest, update_available } = await ask('POST', '/check');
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
  const [command, from] = process.argv.slice(2);
  if (command === 'serve') await serve();
  else if (command === 'request') await request();
  else if (command === 'setup') {
    const { first, created } = install('/openfibu', source);
    console.log(created ? 'Eingerichtet. Deine Zugangsdaten stehen in der Datei .env.' : 'Schon eingerichtet. Es wurde nichts geändert.');
    // Without access to Docker this cannot see another installation, so it asks.
    if (first) console.log('Lief OpenFibu auf diesem Rechner schon in einem anderen Ordner? Dann starte es dort und nicht hier: Dieser Ordner hat neue Passwörter, die nicht zu deinen Daten passen.');
  } else if (command === 'run' && from) {
    const { state } = await runUpdate({ root: process.cwd(), source, from, to: process.env.OPENFIBU_VERSION });
    process.exitCode = state === 'done' ? 0 : 1;
  } else {
    console.error('setup | serve | run <version> | request');
    process.exitCode = 1;
  }
}
