import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// .github/workflows/selfhost.yml runs the same script on a Linux machine with real Docker.
const SCRIPT = new URL('./install.sh', import.meta.url).pathname;

const FAKES = {
  // Answers what the script asks, notes the rest. The state comes from FAKE_*.
  docker: `
[ -z "\${FAKE_NEEDS_SUDO:-}" ] || [ -n "\${VIA_SUDO:-}" ] || exit 1
case "$1 $2" in
  'ps --all') printf '%s' "\${FAKE_FOLDERS:-}" ;;
  'volume inspect') [ -n "\${FAKE_VOLUME:-}" ] ;;
  'run --rm') echo setup >> "$CALLS"; [ -e .env ] || printf 'OPENFIBU_URL=http://localhost:3080\\nPOSTGRES_PASSWORD=new\\n' > .env ;;
  'compose up') echo up >> "$CALLS"; [ -z "\${FAKE_UP_FAILS:-}" ] ;;
esac`,
  sudo: 'VIA_SUDO=1 exec "$@"',
  uname: 'echo Linux',
  id: `case "$1" in -u) echo "\${FAKE_UID:-1000}" ;; *) echo person ;; esac`,
};

function machine(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'openfibu-install-')));
  t.after(() => rmSync(base, { recursive: true }));
  const bin = join(base, 'bin');
  mkdirSync(bin);
  for (const [name, text] of Object.entries(FAKES)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const calls = join(base, 'calls');
  return {
    base,
    folder(name, env) {
      const path = join(base, name);
      mkdirSync(path);
      if (env) writeFileSync(join(path, '.env'), env);
      return path;
    },
    /** Without a terminal, so the script prints the invite command instead of asking. */
    install(dir, state = {}) {
      rmSync(calls, { force: true });
      return new Promise((done, fail) => {
        const child = spawn('sh', [SCRIPT, ...(dir ? [dir] : [])], {
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { PATH: `${bin}:${process.env.PATH}`, HOME: base, CALLS: calls, ...state },
        });
        let text = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { text += data; });
        child.on('error', fail);
        child.on('close', (code) => done({ code, text, calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [] }));
      });
    },
  };
}

const ENV = 'OPENFIBU_URL=http://localhost:3080\nPOSTGRES_PASSWORD=mine\n';

test('a new machine gets OpenFibu in ~/openfibu, and the same folder works again', async (t) => {
  const { base, install } = machine(t);
  const dir = join(base, 'openfibu');
  const first = await install();
  assert.equal(first.code, 0, first.text);
  assert.deepEqual(first.calls, ['setup', 'up']);
  assert.ok(first.text.includes(`cd "${dir}" && docker compose run --rm invite`), first.text);
  assert.ok(!first.text.includes('sudo'), first.text);

  const env = readFileSync(join(dir, '.env'), 'utf8');
  const again = await install(undefined, { FAKE_FOLDERS: `${dir}\n`, FAKE_VOLUME: '1' });
  assert.equal(again.code, 0, again.text);
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), env);
});

test('a second folder changes nothing and names the first one', async (t) => {
  const { base, folder, install } = machine(t);
  const first = folder('first folder', ENV);
  for (const state of [{}, { FAKE_VOLUME: '1' }]) {
    const { code, text, calls } = await install(join(base, 'second'), { FAKE_FOLDERS: `${first}\n`, ...state });
    assert.equal(code, 1);
    assert.ok(text.includes(`im Ordner ${first}.`), text);
    assert.ok(text.includes(`cd "${first}" && docker compose up -d --wait`), text);
    assert.deepEqual(calls, []);
    assert.ok(!existsSync(join(base, 'second')));
  }
  // Even with a .env of its own, for example from an earlier attempt.
  const { code, calls } = await install(folder('third', ENV), { FAKE_FOLDERS: `${first}\n`, FAKE_VOLUME: '1' });
  assert.deepEqual([code, calls], [1, []]);
});

test('data without its passwords stops the installation', async (t) => {
  const { base, folder, install } = machine(t);
  const dir = join(base, 'openfibu');
  const stopped = await install(dir, { FAKE_VOLUME: '1' });
  assert.equal(stopped.code, 1);
  assert.ok(stopped.text.includes(`in ${dir} fehlt die Datei .env`), stopped.text);
  assert.deepEqual(stopped.calls, []);
  assert.ok(!existsSync(dir));

  folder('openfibu', ENV);
  assert.equal((await install(dir, { FAKE_VOLUME: '1' })).code, 0);
});

test('a moved folder is still the same installation', async (t) => {
  const { base, folder, install } = machine(t);
  const old = folder('old', ENV);
  renameSync(old, join(base, 'moved'));
  const { code, text } = await install(join(base, 'moved'), { FAKE_FOLDERS: `${old}\n`, FAKE_VOLUME: '1' });
  assert.equal(code, 0, text);
});

test('every hint is a command that works on this machine', async (t) => {
  const { base, folder, install } = machine(t);
  const dir = join(base, 'openfibu');
  // Every docker command in the output, with or without sudo in front.
  const commands = (text) => text.match(/(?:sudo )?docker compose [a-z]+/g);
  const other = folder('other', ENV);
  const cases = [
    {},
    { FAKE_UP_FAILS: '1' },
    { FAKE_FOLDERS: `${other}\n` },
  ];
  for (const state of cases) {
    for (const [user, sudo] of [[{}, false], [{ FAKE_NEEDS_SUDO: '1' }, true]]) {
      const { text } = await install(dir, { ...state, ...user });
      const found = commands(text);
      assert.ok(found?.length, text);
      for (const command of found) assert.equal(command.startsWith('sudo '), sudo, text);
    }
  }
  const { code, text } = await install(dir, { FAKE_NEEDS_SUDO: '1', FAKE_UID: '0' });
  assert.equal(code, 1);
  assert.ok(text.includes('Starte es mit: systemctl start docker'), text);
});

test('a folder of someone else is refused before anything happens', { skip: process.getuid() === 0 }, async (t) => {
  const { folder, install } = machine(t);
  const dir = folder('foreign');
  chmodSync(dir, 0o555);
  const { code, text, calls } = await install(dir);
  assert.equal(code, 1);
  assert.ok(text.includes(`In ${dir} darfst du nichts anlegen`), text);
  assert.deepEqual(calls, []);
});
