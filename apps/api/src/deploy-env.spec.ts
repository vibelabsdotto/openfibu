import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..', '..');

/** Read with a default or set by the runtime itself; production need not forward them. */
const IMAGE_DEFAULTS: Record<string, string> = {
  FINTS_API_REPLICAS: 'defaults to 1; production runs exactly one replica',
  JAVA_BIN: 'defaults to java from the runtime image PATH',
  PATH: 'set by every process environment',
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

function composeApiKeys(): Set<string> {
  const lines = readFileSync(join(root, 'docker-compose.yaml'), 'utf8').split(
    '\n',
  );
  const start = lines.findIndex((l) => l === '  api:');
  const env = lines.findIndex((l, i) => i > start && l === '    environment:');
  const keys = new Set<string>();
  for (const line of lines.slice(env + 1)) {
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
  it('forwards every env var the API reads through docker-compose.yaml', () => {
    const forwarded = new Set([...composeApiKeys(), ...dockerfileEnvKeys()]);
    expect(forwarded.size).toBeGreaterThan(10);
    const missing = [...readEnvKeys()]
      .filter((key) => !forwarded.has(key) && !(key in IMAGE_DEFAULTS))
      .sort();
    // Coolify runs raw Compose: a variable set in Coolify only reaches the API
    // container when the api service lists it under environment.
    expect(missing).toEqual([]);
  });
});
