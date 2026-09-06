import { readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const mode = process.argv[2] ?? 'syntax';
if (!['syntax', 'build'].includes(mode)) throw new Error(`Unbekannter Gate-Modus: ${mode}`);
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(path.join(dir, entry.name)) : /\.(?:mjs|js)$/.test(entry.name) ? [path.join(dir, entry.name)] : []);
}
const sources = ['bin', 'lib', 'scripts', 'test'].flatMap((dir) => files(path.join(root, dir)));
for (const source of sources) {
  const result = spawnSync(process.execPath, ['--check', source], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || `Syntaxfehler: ${source}`);
}
console.log(`ESM-Syntax geprüft: ${sources.length} Dateien. Plain JavaScript, kein TypeScript-Compiler und kein statischer Typnachweis.`);
if (mode === 'build') {
  const { HANDLERS } = await import('../lib/run.mjs');
  for (const [command, handler] of Object.entries(HANDLERS)) assert.equal(typeof handler, 'function', command);
  const home = mkdtempSync(path.join(os.tmpdir(), 'accounting-cli-build-'));
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config') };
    delete env.ACCOUNTING_INSTANCE;
    delete env.NODE_OPTIONS;
    const result = spawnSync(process.execPath, [path.join(root, 'bin/vibe-accounting.js'), '--json', '--help'], { cwd: home, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(JSON.parse(result.stdout).help, /vibe-accounting/);
    console.log('ESM-Build geprüft: Module geladen und Binär-Einstieg ausgeführt. Source-Distribution, kein Bundle erzeugt.');
  } finally { rmSync(home, { recursive: true, force: true }); }
}
