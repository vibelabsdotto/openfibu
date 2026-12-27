import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertAuthSecret } from './common/security/auth-config';

const root = join(__dirname, '..', '..', '..');

/** Read with a default or set by the runtime itself; production need not forward them. */
const IMAGE_DEFAULTS: Record<string, string> = {
  FINTS_API_REPLICAS: 'defaults to 1; production runs exactly one replica',
  OPENFIBU_PLATFORM: 'only set in compose.coolify.yaml',
  JAVA_BIN: 'defaults to java from the runtime image PATH',
  PATH: 'set by every process environment',
  UPDATER_URL: 'only the self-hosted package has an updater',
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return ['coverage', 'testing'].includes(entry.name)
        ? []
        : sourceFiles(path);
    return /\.ts$/.test(entry.name) && !/\.spec\.ts$|testing/.test(entry.name)
      ? [path]
      : [];
  });
}

function readEnvKeys(): Set<string> {
  const pattern =
    /config\.get(?:OrThrow)?(?:<[^>]+>)?\(\s*'([A-Z][A-Z0-9_]+)'|process\.env\.([A-Z][A-Z0-9_]+)|process\.env\[\s*'([A-Z][A-Z0-9_]+)'/g;
  const keys = new Set<string>();
  for (const file of sourceFiles(join(root, 'apps/api/src')))
    for (const m of readFileSync(file, 'utf8').matchAll(pattern))
      keys.add(m[1] ?? m[2] ?? m[3]);
  return keys;
}

function composeApiKeys(file: string): Set<string> {
  const lines = readFileSync(join(root, file), 'utf8').split('\n');
  const start = lines.findIndex((l) => l === '  api:');
  const env = lines.findIndex((l, i) => i > start && l === '    environment:');
  const keys = new Set<string>();
  for (const line of lines.slice(env + 1)) {
    if (/^ {6}#/.test(line)) continue;
    const m = /^ {6}([A-Z][A-Z0-9_]+):/.exec(line);
    if (!m) break;
    keys.add(m[1]);
  }
  return keys;
}

function dockerfileEnvKeys(): Set<string> {
  const text = readFileSync(join(root, 'apps/api/Dockerfile'), 'utf8');
  const runtime = text.slice(text.lastIndexOf('FROM '));
  return new Set(
    [...runtime.matchAll(/^\s*(?:ENV\s+)?([A-Z][A-Z0-9_]+)=/gm)].map(
      (m) => m[1],
    ),
  );
}

describe('production env forwarding', () => {
  it.each([
    'docker-compose.yaml',
    'compose.selfhost.yaml',
    'compose.coolify.yaml',
  ])('forwards every env var the API reads through %s', (file) => {
    const forwarded = new Set([
      ...composeApiKeys(file),
      ...dockerfileEnvKeys(),
    ]);
    expect(forwarded.size).toBeGreaterThan(10);
    const missing = [...readEnvKeys()]
      .filter((key) => !forwarded.has(key) && !(key in IMAGE_DEFAULTS))
      .sort();
    // A variable set in Coolify or in .env only reaches the API container when
    // the api service lists it under environment.
    expect(missing).toEqual([]);
  });

  it('never starts with the error text of a compose file as its secret', () => {
    const text = readFileSync(join(root, 'compose.selfhost.yaml'), 'utf8');
    const errors = [...text.matchAll(/\$\{\w+:\?([^}]+)\}/g)].map((m) => m[1]);
    expect(errors.length).toBeGreaterThan(0);
    for (const error of errors) {
      const start = () => assertAuthSecret(error);
      expect(start).toThrow(/compose\.coolify\.yaml/);
      expect(start).not.toThrow(error);
    }
    expect(() => assertAuthSecret('0f'.repeat(32))).not.toThrow();
  });
});
