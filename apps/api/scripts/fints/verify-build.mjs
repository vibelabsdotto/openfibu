import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as lib from 'lib-fints';

// Runs against real CJS output and the installed ESM dependency. No HTTP/DNS.
const artifact = resolve(
  process.argv[2] || 'apps/api/dist/src/banking/fints/index.js',
);
const require = createRequire(import.meta.url);
const adapter = require(artifact);
const { FintsEngine } = require(resolve(artifact, '../engine.js'));
const { fintsDiagnostic } = require(resolve(artifact, '../errors.js'));
const metadata = JSON.parse(
  await readFile(
    new URL('../package.json', import.meta.resolve('lib-fints')),
    'utf8',
  ),
);
assert.equal(metadata.version, '1.5.0');
assert.ok(Number(process.versions.node.split('.')[0]) >= 22);
assert.equal(
  await adapter.validateBankEndpoint('https://8.8.8.8/fints'),
  'https://8.8.8.8/fints',
);
await assert.rejects(adapter.validateBankEndpoint('https://127.0.0.1/'), {
  code: 'fints_endpoint_forbidden',
});
const session = await adapter.createFintsSession({
  bank_id: '10020030',
  bank_url: 'https://8.8.8.8/fints',
  user_id: 'offline-fixture',
  pin: 'offline-fixture',
  product_id: 'OFFLINE',
  product_version: '1.0',
});
await session.close();
const config = lib.FinTSConfig.forFirstTimeUse(
  'OFFLINE',
  '1.0',
  'https://8.8.8.8/fints',
  '10020030',
  'offline-fixture',
  'offline-fixture',
);
let count = 0;
let corruptResponse = false;
const engine = new FintsEngine(lib, config, {
  async send(body) {
    if (corruptResponse) return Buffer.from('OFFLINE-INVALID-BASE64');
    const request = lib.Message.decode(
      Buffer.from(body.toString(), 'base64').toString('latin1'),
    );
    const nr = request.findSegment('HNHBK').msgNr;
    const code = request.findSegment('HKEND') ? '0100' : '0020';
    const raw = `HNHBK:1:3+000000000000+300+OFFLINEDIALOG+${nr}'HIRMG:2:2+${code}::Fixture'HNHBS:3:1+${nr}'`;
    count++;
    return Buffer.from(
      Buffer.from(
        raw.replace('000000000000', String(raw.length).padStart(12, '0')),
        'latin1',
      ).toString('base64'),
    );
  },
  close() {},
});
assert.equal((await engine.synchronize()).success, true);
assert.equal(count, 2);
corruptResponse = true;
await assert.rejects(engine.synchronize(), (error) => {
  assert.equal(error.code, 'fints_protocol_error');
  assert.deepEqual(fintsDiagnostic(error), {
    adapter_reason: 'response_base64_invalid',
    adapter_origin: 'adapter_guard',
  });
  assert.equal(JSON.stringify(error).includes('adapter_reason'), false);
  return true;
});
await engine.close();
assert.equal(config.pin, undefined);
const rejectedEngine = new FintsEngine(
  lib,
  lib.FinTSConfig.forFirstTimeUse(
    'OFFLINE',
    '1.0',
    'https://8.8.8.8/fints',
    '10020030',
    'fixture-user',
    'fixture-pin',
  ),
  {
    async send(body) {
      const request = lib.Message.decode(
        Buffer.from(body.toString(), 'base64').toString('latin1'),
      );
      const nr = request.findSegment('HNHBK').msgNr;
      const raw = `HNHBK:1:3+000000000000+300+OFFLINEDIALOG+${nr}'HIRMG:2:2+9050::SYNTHETIC-PRIVATE-TEXT'HIRMS:3:2:1+9340::SYNTHETIC-PRIVATE-TEXT:SYNTHETIC-PRIVATE-PARAM'HNHBS:4:1+${nr}'`;
      return Buffer.from(
        Buffer.from(
          raw.replace('000000000000', String(raw.length).padStart(12, '0')),
          'latin1',
        ).toString('base64'),
      );
    },
    close() {},
  },
);
await assert.rejects(rejectedEngine.synchronize(), (error) => {
  assert.equal(error.code, 'fints_bank_rejected');
  assert.deepEqual(fintsDiagnostic(error), {
    adapter_reason: 'response_validate',
    adapter_origin: 'adapter_guard',
    bank_return_codes: [9340, 9050],
    request_segments: ['HKIDN', 'HKVVB', 'HKSYN'],
  });
  assert.equal(
    /SYNTHETIC|fixture-user|fixture-pin/.test(
      JSON.stringify(fintsDiagnostic(error)),
    ),
    false,
  );
  assert.equal(
    /bank_return_codes|request_segments|SYNTHETIC/.test(JSON.stringify(error)),
    false,
  );
  return true;
});
await rejectedEngine.close();
console.log(
  JSON.stringify({
    node: process.version,
    artifact,
    lib_fints: metadata.version,
    esm_import: true,
    offline_dialog_messages: count,
    private_endpoint_rejected: true,
    no_bank_contact: true,
    private_diagnostic_verified: true,
    private_bank_codes_verified: true,
    verifier: fileURLToPath(import.meta.url),
  }),
);
