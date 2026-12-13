import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

const legacyMode = 'container:yw7osvmcoktd74dmnurskh4f';
const legacyVolume = 'qbusvlruwvw95dpgewerks9p-vibeaccounting-data';
const runtimeUrl = 'postgresql://va_accounting_runtime@db.invalid/accounting';

for (const [name, overrides] of [
  ['existing deployment', {}],
  ['empty network setting', { MIGRATION_NETWORK_MODE: '' }],
  ['new database container', { MIGRATION_NETWORK_MODE: 'container:test-db', APP_DATA_VOLUME: 'test-data' }],
]) {
  test(name, () => {
    const config = JSON.parse(execFileSync('docker', [
      'compose', '--env-file', '/dev/null', '-f', 'docker-compose.yaml', 'config', '--format', 'json',
    ], {
      cwd: new URL('../', import.meta.url),
      env: { PATH: process.env.PATH, DATABASE_URL: runtimeUrl, ...overrides },
      encoding: 'utf8',
    }));
    const { api, 'db-upgrade': job } = config.services;
    assert.equal(job.network_mode, overrides.MIGRATION_NETWORK_MODE || legacyMode);
    assert.equal(api.network_mode, undefined);
    assert.equal(api.depends_on['db-upgrade'].condition, 'service_completed_successfully');

    const owner = new URL(job.environment.MIGRATION_DATABASE_URL);
    assert.equal(owner.hostname, '127.0.0.1');
    assert.equal(owner.username, 'va_accounting_owner');
    assert.equal(job.environment.DB_RUNTIME_ROLE, new URL(runtimeUrl).username);
    assert.equal(job.environment.DATABASE_URL, undefined);
    assert.equal(api.environment.DATABASE_URL, runtimeUrl);
    assert.doesNotMatch(JSON.stringify(api.environment), /va_accounting_owner|MIGRATION_DATABASE_URL|DB_RUNTIME_ROLE|MIGRATION_NETWORK_MODE/);

    const volume = config.volumes['accounting-data'];
    assert.equal(volume.external, true);
    assert.equal(volume.name, overrides.APP_DATA_VOLUME ?? legacyVolume);
    assert.equal(api.volumes.find(mount => mount.target === '/data')?.source, 'accounting-data');
  });
}
