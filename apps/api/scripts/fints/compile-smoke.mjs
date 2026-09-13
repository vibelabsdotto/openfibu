import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const api = fileURLToPath(new URL('../../', import.meta.url));
const temporary = await mkdtemp(
  fileURLToPath(new URL('.build-', import.meta.url)),
);
function run(args) {
  const result = spawnSync(process.execPath, args, {
    cwd: api,
    stdio: 'inherit',
    timeout: 120_000,
  });
  if (result.error || result.status !== 0)
    throw new Error('FinTS compiled-artifact verification failed');
}
try {
  run([
    require.resolve('typescript/bin/tsc'),
    '--strict',
    '--module',
    'NodeNext',
    '--moduleResolution',
    'NodeNext',
    '--target',
    'ES2023',
    '--esModuleInterop',
    '--skipLibCheck',
    '--types',
    'node',
    '--outDir',
    temporary,
    '--rootDir',
    resolve(api, 'src/banking/fints'),
    resolve(api, 'src/banking/fints/index.ts'),
  ]);
  run([
    fileURLToPath(new URL('verify-build.mjs', import.meta.url)),
    resolve(temporary, 'index.js'),
  ]);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
