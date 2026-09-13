import { validateBankSourceContent } from './bank-source';
import {
  redactText,
  redactValue,
  redactStackTrace,
  REDACTED,
} from '../common/log-redaction';

export const camtFixture = Buffer.from(
  '<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><Stmt><Id>fixture</Id></Stmt></BkToCstmrStmt></Document>',
);
export const mt940Fixture = Buffer.from(
  ':20:FIXTURE\r\n:25:DE02120300000000202051\r\n:28C:00001/001\r\n:60F:C260901EUR0,00\r\n:61:2609020902C1,00NTRFREFERENCE\r\n:86:Synthetic fixture\r\n:62F:C260902EUR1,00\r\n',
);

describe('bank source content and log boundaries', () => {
  it('accepts CAMT and MT940 separately without interpreting CAMT as an invoice', async () => {
    await expect(validateBankSourceContent(camtFixture, 'camt')).resolves.toBe(
      'application/xml',
    );
    await expect(
      validateBankSourceContent(mt940Fixture, 'mt940'),
    ).resolves.toBe('text/plain');
    await expect(
      validateBankSourceContent(
        Buffer.concat([mt940Fixture, mt940Fixture]),
        'mt940',
      ),
    ).resolves.toBe('text/plain');
  });
  it.each([
    Buffer.from('<Invoice/>'),
    Buffer.from(
      '<Document xmlns="https://wrong.invalid"><BkToCstmrStmt><Stmt/></BkToCstmrStmt></Document>',
    ),
    Buffer.from(camtFixture.toString().replace('</Stmt>', '</Wrong>')),
    Buffer.from(
      camtFixture
        .toString()
        .replace(
          '<Stmt>',
          '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///etc/passwd">]><Stmt>',
        ),
    ),
    Buffer.from(camtFixture.toString().replace('<Stmt>', '<Stmt>&unknown;')),
    Buffer.concat([camtFixture, Buffer.from('<extra/>')]),
    Buffer.from('<Document>truncated'),
    mt940Fixture,
  ])('rejects non-CAMT, malformed XML and entities', async (bytes) => {
    await expect(validateBankSourceContent(bytes, 'camt')).rejects.toThrow();
  });
  it.each([
    Buffer.from('not a statement'),
    camtFixture,
    Buffer.from(':20:FIXTURE\n:25:ACCOUNT\n:28C:1/1\n:60F:C260901EUR0,00'),
    Buffer.concat([mt940Fixture, Buffer.from('\0')]),
  ])('rejects invalid or truncated MT940', async (bytes) => {
    await expect(validateBankSourceContent(bytes, 'mt940')).rejects.toThrow();
  });
  it('deeply redacts banking access, challenges, client errors and serialized nested values', () => {
    const input = {
      safe: [
        {
          amount_decimal: '1.00001',
          PIN: 'pin-value',
          user_id: 'login-value',
          banking_info: { payload: 'parameters' },
          challenge: { text: 'approve secret' },
          fintsConfig: { nested: 'config-secret' },
          selected_tan_media_name: 'device-secret',
        },
      ],
      error: new Error('unlabelled bank response'),
      bytes: Buffer.from('raw-bank'),
      nested: '{"tan":"123456"}',
    };
    const output = JSON.stringify(redactValue(input));
    for (const secret of [
      'pin-value',
      'login-value',
      'parameters',
      'approve secret',
      'config-secret',
      'device-secret',
      'unlabelled bank response',
      'raw-bank',
      '123456',
    ])
      expect(output).not.toContain(secret);
    expect(output).toContain('1.00001');
    expect(input.safe[0].PIN).toBe('pin-value');
  });
  it.each([
    'pin = "spaces and secret"',
    'TAN: 123456',
    'user_id=bank-login',
    '{"banking_info": {"nested":"secret"}}',
    'config = { deep: [ "secret" ] }',
    'challenge: multiline\nsecret',
    'HNHBK:1:3+bank-secret',
  ])('omits free-form bank payload %s', (text) =>
    expect(redactText(text)).toBe(REDACTED),
  );
  it('never invokes logging getters, survives cycles and omits error-message stack spoofing', () => {
    const getter = jest.fn(() => 'secret');
    const input: Record<string, unknown> = {};
    Object.defineProperty(input, 'details', { get: getter, enumerable: true });
    input.self = input;
    expect(redactValue(input)).toEqual({ details: REDACTED, self: REDACTED });
    expect(getter).not.toHaveBeenCalled();
    const message = 'bank-error\n    at secret-value (spoof:1:1)';
    const stack = redactStackTrace(
      `Error: ${message}\n    at safe (/app/handler.ts:1:1)`,
      message,
    );
    expect(stack).not.toContain('secret-value');
    expect(stack).toContain('at safe');
  });
});
