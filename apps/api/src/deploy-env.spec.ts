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

/** document-storage.ts puts these names together from the provider prefix. */
function storageKeys(prefix: 'S3' | 'R2'): string[] {
  return ['ENDPOINT', 'BUCKET', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY']
    .concat(prefix === 'S3' ? 'REGION' : [])
    .map((name) => `${prefix}_${name}`);
}

function composeApiKeys(file: string): Set<string> {
  const lines = readFileSync(join(root, file), 'utf8').split('\n');
  const keys = new Set<string>();
  const collect = (from: number, indent: string) => {
    for (const line of lines.slice(from + 1)) {
      if (!line.startsWith(indent)) break;
      const entry = line.slice(indent.length);
      if (entry.startsWith('#')) continue;
      const shared = /^<<: \*(\w+)$/.exec(entry);
      const m = /^([A-Z][A-Z0-9_]+):/.exec(entry);
      if (shared)
        collect(
          lines.findIndex((l) => l.endsWith(`: &${shared[1]}`)),
          '  ',
        );
      else if (m) keys.add(m[1]);
      else break;
    }
  };
  const start = lines.findIndex((l) => l === '  api:');
  collect(
    lines.findIndex((l, i) => i > start && l === '    environment:'),
    '      ',
  );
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
    ['docker-compose.yaml', storageKeys('R2')],
    ['compose.selfhost.yaml', [...storageKeys('S3'), ...storageKeys('R2')]],
    ['compose.coolify.yaml', [...storageKeys('S3'), ...storageKeys('R2')]],
  ])('forwards every env var the API reads through %s', (file, storage) => {
    const forwarded = new Set([
      ...composeApiKeys(file),
      ...dockerfileEnvKeys(),
    ]);
    expect(forwarded.size).toBeGreaterThan(10);
    const missing = [...readEnvKeys(), ...storage]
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
