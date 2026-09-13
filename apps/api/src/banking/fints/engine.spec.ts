import { FintsEngine, type Library } from './engine';
import { fintsDiagnostic } from './errors';
import { parseMt940 } from './statements';
import type { FintsAccount } from './types';
import {
  bankInfo,
  camtPayload,
  minimalCamt,
  NUMBER,
  response,
  tanPayload,
  loadLibraryTesting,
  libraryLogCalls,
  encodeSegment,
} from './fixtures.testing';

let lib: Library;
beforeAll(() => {
  lib = loadLibraryTesting();
});
function setup(
  cases: { payload?: string; codes?: number[]; params?: string[] }[],
  mt940 = false,
) {
  const info = bankInfo();
  if (mt940)
    info.upd!.bankAccounts[0].allowedTransactions = [
      { transId: 'HKKAZ', numSignatures: 1 },
    ];
  const config = lib.FinTSConfig.fromBankingInformation(
    'OFFLINE',
    '1.0',
    info,
    'fixture',
    'dummy-pin',
    900,
  );
  const bodies: string[] = [];
  const send = jest.fn(async (body: Buffer) => {
    await Promise.resolve();
    bodies.push(
      Buffer.from(body.toString('ascii'), 'base64').toString('latin1'),
    );
    const item = cases.shift();
    if (!item) throw new Error('Unexpected offline request');
    return response(lib, body, item.payload, item.codes, item.params);
  });
  return {
    engine: new FintsEngine(lib, config, { send, close: jest.fn() }),
    send,
    bodies,
    config,
  };
}
function pinTanEnvelope(payload: string): string {
  // Offline PIN/TAN envelope encoded by the installed upstream library.
  const header = encodeSegment(lib, 'HNVSK', 3, {
    secProfile: { secMethod: 'PIN', secVersion: 1 },
    secFunc: 998,
    secRole: 1,
    secId: { partyType: 1, partyID: 'SYSTEM01' },
    dateTime: { type: 1 },
    encryption: {
      use: 2,
      mode: 2,
      algorithm: 13,
      keyParamValue: '\0'.repeat(8),
      keyParamName: 5,
      initParamName: 1,
    },
    key: {
      bank: { country: 280, bankId: '10020030' },
      userId: 'fixture',
      keyType: 'V',
      keyNr: 0,
      keyVersion: 0,
    },
    compressMethod: 0,
  });
  return (
    header +
    encodeSegment(lib, 'HNVSD', 1, {
      encryptedData: payload,
    })
  );
}
describe('real upstream dialogs with per-session hardening', () => {
  it.each(['initialization', 'camt', 'mt940', 'balance'] as const)(
    'retains only bank codes and actual request segments on %s rejection',
    async (stage) => {
      const sensitive = 'SYNTHETIC-PRIVATE-BANK-TEXT';
      const payload = encodeSegment(lib, 'HIRMS', 2, {
        answers: [9340, 3920, 9340].map((code) => ({
          code,
          refElement: '1',
          text: sensitive,
          params: [sensitive],
        })),
      });
      const rejection = { payload, codes: [9050, 30] };
      const { engine, send } = setup(
        stage === 'initialization'
          ? [rejection]
          : [{}, rejection, { codes: [100] }],
        stage === 'mt940',
      );
      try {
        const work =
          stage === 'initialization'
            ? engine.synchronize()
            : stage === 'balance'
              ? engine.balance(NUMBER)
              : engine.statements(NUMBER, '2026-09-01', '2026-09-02');
        const error: unknown = await work.catch((value: unknown) => value);
        expect(error).toMatchObject({ code: 'fints_bank_rejected' });
        expect(fintsDiagnostic(error)).toEqual({
          adapter_reason: 'response_validate',
          adapter_origin: 'adapter_guard',
          bank_return_codes: [9340, 9050, 3920, 30],
          request_segments:
            stage === 'initialization'
              ? ['HKIDN', 'HKVVB', 'HKTAN']
              : [
                  stage === 'balance'
                    ? 'HKSAL'
                    : stage === 'mt940'
                      ? 'HKKAZ'
                      : 'HKCAZ',
                  'HKTAN',
                ],
        });
        expect(send).toHaveBeenCalledTimes(stage === 'initialization' ? 1 : 2);
        expect(JSON.stringify(fintsDiagnostic(error))).not.toContain(sensitive);
        expect(JSON.stringify(error)).not.toMatch(
          /bank_return_codes|request_segments/,
        );
        expect(error).not.toHaveProperty('cause');
      } finally {
        await engine.close();
      }
    },
  );
  it.each([
    [
      'message_length_mismatch',
      (text: string) =>
        text.replace(/HNHBK:1:3\+\d{12}/, 'HNHBK:1:3+000000000001'),
    ],
    [
      'header_number_mismatch',
      (text: string) => text.replace(/(\+300\+DIALOG01\+)\d+/, '$19'),
    ],
    [
      'trailer_number_mismatch',
      (text: string) => text.replace(/(HNHBS:99:1\+)\d+/, '$19'),
    ],
    ['segment_terminator_missing', (text: string) => text.slice(0, -1)],
  ] as const)(
    'identifies the exact wire guard: %s',
    async (reason, corrupt) => {
      const { engine, send } = setup([]);
      send.mockImplementationOnce(async (body: Buffer) => {
        await Promise.resolve();
        const valid = response(lib, body);
        const text = Buffer.from(valid.toString('ascii'), 'base64').toString(
          'latin1',
        );
        return Buffer.from(
          Buffer.from(corrupt(text), 'latin1').toString('base64'),
          'ascii',
        );
      });
      const error: unknown = await engine
        .synchronize()
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'fints_protocol_error' });
      expect(fintsDiagnostic(error)).toEqual({
        adapter_reason: reason,
        adapter_origin: 'adapter_guard',
      });
      await engine.close();
    },
  );

  it('distinguishes an unexpected library exception from a local protocol guard', async () => {
    const { engine } = setup([]);
    const start = jest
      .spyOn(lib.Dialog.prototype, 'start')
      .mockRejectedValueOnce(
        Object.assign(new Error('SYNTHETIC-BANK-SECRET'), {
          stack: 'SYNTHETIC-BANK-SECRET',
        }),
      );
    try {
      const error: unknown = await engine
        .synchronize()
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'fints_protocol_error' });
      expect(fintsDiagnostic(error)).toEqual({
        adapter_reason: 'dialog_start',
        adapter_origin: 'unexpected_exception',
      });
      expect(JSON.stringify(error)).not.toContain('SYNTHETIC-BANK-SECRET');
    } finally {
      start.mockRestore();
      await engine.close();
    }
  });
  it('retains the rejected result code and order when the library marks a result unsuccessful', async () => {
    const { engine } = setup([]);
    const start = jest
      .spyOn(lib.Dialog.prototype, 'start')
      .mockImplementationOnce(async function (
        this: InstanceType<Library['Dialog']>,
      ) {
        await Promise.resolve();
        this.hasEnded = true;
        this.responses.set('HKIDN', {
          dialogId: 'FIXTURE',
          bankingInformationUpdated: false,
          requiresTan: false,
          success: true,
          bankAnswers: [{ code: 20, text: 'Fixture' }],
        });
        this.responses.set('HKCAZ', {
          dialogId: 'FIXTURE',
          bankingInformationUpdated: false,
          requiresTan: false,
          success: false,
          bankAnswers: [
            {
              code: 3076,
              text: 'SYNTHETIC-BANK-SECRET',
              params: ['SYNTHETIC-BANK-SECRET'],
            },
          ],
        });
        return this.responses;
      });
    try {
      const error: unknown = await engine
        .statements(NUMBER, '2026-09-01', '2026-09-02')
        .catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code: 'fints_bank_rejected' });
      expect(fintsDiagnostic(error)).toEqual({
        adapter_reason: 'dialog_response',
        adapter_origin: 'adapter_guard',
        bank_return_codes: [3076],
        request_segments: ['HKCAZ'],
      });
    } finally {
      start.mockRestore();
      await engine.close();
    }
  });
  it('reproduces upstream empty-success and fatal/TAN bugs at its caller seam', async () => {
    const config = lib.FinTSConfig.fromBankingInformation(
      'OFFLINE',
      '1.0',
      bankInfo(),
      'fixture',
      'dummy-pin',
      900,
    );
    const client: any = new lib.FinTSClient(config);
    let bank = new lib.Message([
      {
        header: { segId: 'HNHBK', segNr: 1, version: 3 },
        dialogId: 'D',
      } as any,
      {
        header: { segId: 'HIRMG', segNr: 2, version: 2 },
        answers: [{ code: 20, text: 'Fixture' }],
      } as any,
      lib.decode(camtPayload(lib, '<Document><broken>')),
    ]);
    client.startCustomerOrderInteraction = (interaction: any) => {
      interaction.dialog = { config };
      return interaction.handleClientResponse(bank);
    };
    const before = libraryLogCalls.length;
    {
      const malformed = await client.getAccountStatements(NUMBER);
      expect(malformed.success).toBe(true);
      expect(malformed.statements).toEqual([]);
      expect(libraryLogCalls.slice(before)).toEqual(['warn']);
      bank = new lib.Message([
        {
          header: { segId: 'HNHBK', segNr: 1, version: 3 },
          dialogId: 'D',
        } as any,
        {
          header: { segId: 'HIRMG', segNr: 2, version: 2 },
          answers: [
            { code: 30, text: 'Fixture' },
            { code: 9340, text: 'Fixture' },
          ],
        } as any,
        lib.decode(tanPayload(lib)),
      ]);
      expect(await client.getAccountStatements(NUMBER)).toMatchObject({
        success: true,
        requiresTan: true,
      });
    }
  });
  it('stops after the configured page limit before requesting another page', async () => {
    const cases = Array.from({ length: 100 }, (_, i) => ({
      payload: camtPayload(lib, minimalCamt()),
      codes: [20, 3040],
      params: [`PAGE${i}`],
    }));
    const { engine, send } = setup([{}, ...cases, { codes: [100] }]);
    await expect(
      engine.statements(NUMBER, '2026-09-01', '2026-09-02'),
    ).rejects.toMatchObject({ code: 'fints_limit_exceeded' });
    expect(send).toHaveBeenCalledTimes(101);
    await engine.close();
  });
  it('does not turn a missing final continuation payload into a partial success', async () => {
    const { engine } = setup([
      {},
      {
        payload: camtPayload(lib, minimalCamt()),
        codes: [20, 3040],
        params: ['N'],
      },
      {},
      { codes: [100] },
    ]);
    await expect(
      engine.statements(NUMBER, '2026-09-01', '2026-09-02'),
    ).rejects.toMatchObject({ code: 'fints_protocol_error' });
    await engine.close();
  });
  it('collects all CAMT messages and retains the original bytes', async () => {
    const xml = minimalCamt();
    const { engine, send, bodies } = setup([
      {},
      { payload: camtPayload(lib, xml), codes: [20, 3040], params: ['NEXT'] },
      { payload: camtPayload(lib, xml.replace('0.10005', '0.2')) },
      { codes: [100] },
    ]);
    const result = await engine.statements(NUMBER, '2026-09-01', '2026-09-02');
    expect(result.rawStatements).toHaveLength(2);
    expect(result.rawStatements![0].bytes).toEqual(Buffer.from(xml, 'utf8'));
    expect(send).toHaveBeenCalledTimes(4);
    expect(bodies[2]).toContain('NEXT');
    await engine.close();
  });
  it('TAN on a later CAMT page resumes that page and keeps prior data', async () => {
    const { engine, bodies } = setup([
      {},
      {
        payload: camtPayload(lib, minimalCamt()),
        codes: [20, 3040],
        params: ['NEXT'],
      },
      { payload: tanPayload(lib), codes: [30] },
      {
        payload: camtPayload(lib, minimalCamt('2.00')),
        codes: [20, 3040],
        params: ['LAST'],
      },
      { payload: camtPayload(lib, minimalCamt('3.00')) },
      { codes: [100] },
    ]);
    const first = await engine.statements(NUMBER, '2026-09-01', '2026-09-02');
    expect(first.requiresTan).toBe(true);
    const last = await engine.resume(first.tanReference!, '876543');
    expect(last.requiresTan).toBe(false);
    expect(last.rawStatements).toHaveLength(3);
    expect(bodies[3]).toContain('876543');
    expect(bodies[4]).not.toContain('876543');
    expect(bodies[4]).toContain('LAST');
    await engine.close();
  });
  it('handles TAN during the initialization of a balance request', async () => {
    const balance =
      "HISAL:5:7+DE89370400440532013000:TESTDEFFXXX:12345678::280:10020030+Giro+EUR+D:9007199254740991,10005:EUR:20260901'";
    const { engine } = setup([
      { payload: tanPayload(lib), codes: [30] },
      {},
      { payload: balance },
      { codes: [100] },
    ]);
    const first = await engine.balance(NUMBER);
    expect(first.requiresTan).toBe(true);
    const last = await engine.resume(first.tanReference!, '654321');
    expect(last.exactBalance).toEqual({
      amount_eur: '-9007199254740991.10005',
      currency: 'EUR',
      as_of: '2026-09-01',
    });
    await engine.close();
  });
  it('joins all MT940 pages without changing raw bytes', async () => {
    const raw = ':20:RAW\r\n:25:TEST';
    const a = raw.slice(0, 9),
      b = raw.slice(9);
    const { engine } = setup(
      [
        {},
        {
          payload: `HIKAZ:5:7+@${a.length}@${a}'`,
          codes: [20, 3040],
          params: ['N'],
        },
        { payload: `HIKAZ:5:7+@${b.length}@${b}'` },
        { codes: [100] },
      ],
      true,
    );
    const result = await engine.statements(NUMBER, '2026-09-01', '2026-09-02');
    expect(result.rawStatements![0]).toEqual({
      format: 'mt940',
      bytes: Buffer.from(raw, 'latin1'),
    });
    await engine.close();
  });
  it.each(["'", '?', '+', ':', '@', 'ü', '\r', '\n'])(
    'preserves original MT940 bytes when a binary page ends at %j',
    async (boundary) => {
      const account: FintsAccount = {
        account_key: 'offline-account',
        account_number: NUMBER,
        sub_account: '',
        iban: 'DE89370400440532013000',
        bic: 'TESTDEFFXXX',
        name: 'Giro',
        holder: 'Fixture',
        currency: 'EUR',
        can_sync: true,
        can_balance: false,
      };
      const purpose = "Fee for O'Neil + Müller? literal @3@x:'end";
      const raw = `:20:OFFLINE\r\n:25:${account.iban}\r\n:28C:1/1\r\n:60F:C260901EUR10,00\r\n:61:260901D1,00NTRFNONREF\r\n:86:${purpose}\r\n:62F:C260901EUR9,00\r\n`;
      const at = raw.indexOf(boundary, raw.indexOf(':86:') + 4) + 1;
      expect(at).toBeGreaterThan(0);
      const pages = [raw.slice(0, at), raw.slice(at)];
      const { engine } = setup(
        [
          {},
          ...pages.map((part, i) => ({
            payload: `HIKAZ:5:7+@${part.length}@${part}'`,
            ...(i === 0 ? { codes: [20, 3040], params: ['NEXT'] } : {}),
          })),
          { codes: [100] },
        ],
        true,
      );
      try {
        const result = await engine.statements(
          NUMBER,
          '2026-09-01',
          '2026-09-02',
        );
        expect(result.success).toBe(true);
        expect(result.rawStatements).toHaveLength(1);
        expect(result.rawStatements![0].bytes).toEqual(
          Buffer.from(raw, 'latin1'),
        );
        expect(
          parseMt940(
            {
              ...result.rawStatements![0],
              account_key: account.account_key,
              source_key: 'offline-source',
            },
            account,
          )[0].purpose,
        ).toBe(purpose);
      } finally {
        await engine.close();
      }
    },
  );
  it.each([false, true])(
    'preserves every binary byte at every page boundary, envelope=%s',
    async (wrapped) => {
      // Opaque transport fixtures, deliberately not parseable MT940 statements.
      // This exercises byte framing only; financial validity has separate tests.
      const original = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
      for (let boundary = 1; boundary < original.length; boundary++) {
        const pages = [
          original.subarray(0, boundary),
          original.subarray(boundary),
        ];
        const { engine } = setup(
          [
            {},
            ...pages.map((part, i) => {
              const payload = encodeSegment(lib, 'HIKAZ', 7, {
                bookedTransactions: part.toString('latin1'),
                notedTransactions:
                  "Pending +?@3@x:' must not enter the archive",
              });
              return {
                payload: wrapped ? pinTanEnvelope(payload) : payload,
                ...(i === 0 ? { codes: [20, 3040], params: ['NEXT'] } : {}),
              };
            }),
            { codes: [100] },
          ],
          true,
        );
        try {
          const result = await engine.statements(
            NUMBER,
            '2026-09-01',
            '2026-09-02',
          );
          expect(result.rawStatements).toEqual([
            { format: 'mt940', bytes: original },
          ]);
        } finally {
          await engine.close();
        }
      }
    },
  );
  it('keeps escaped nonbinary fields and separate CAMT documents inside an envelope', async () => {
    const xml = minimalCamt().replace(
      '<Id>Fixture</Id>',
      "<Id>O'Neil?+@3@x:</Id>",
    );
    const payload =
      encodeSegment(lib, 'HIRMS', 2, {
        answers: [{ code: 20, reference: '', text: "O'Neil?+@3@x:" }],
      }) + camtPayload(lib, xml);
    const { engine } = setup([
      {},
      { payload: pinTanEnvelope(payload) },
      { codes: [100] },
    ]);
    try {
      const result = await engine.statements(
        NUMBER,
        '2026-09-01',
        '2026-09-02',
      );
      expect(result.rawStatements).toEqual([
        { format: 'camt', bytes: Buffer.from(xml, 'utf8') },
      ]);
    } finally {
      await engine.close();
    }
  });
  it.each([
    '@999999999999999999999@x',
    '@4@abc',
    '@2@abc',
    '@3x@abc',
    '@-1@x',
    '@3abc',
    'not-binary',
    '@3@abc+@4@xyz',
    '@3@abc+@1@x+@1@y',
  ])('rejects invalid HIKAZ binary framing %j', async (fields) => {
    const { engine } = setup(
      [{}, { payload: `HIKAZ:5:7+${fields}'` }, { codes: [100] }],
      true,
    );
    try {
      await expect(
        engine.statements(NUMBER, '2026-09-01', '2026-09-02'),
      ).rejects.toMatchObject({ code: 'fints_protocol_error' });
    } finally {
      await engine.close();
    }
  });
  it.each(['first', 'last'])(
    'fatal errors on the %s page beat simultaneous TAN approval',
    async (where) => {
      const fatal = { payload: tanPayload(lib), codes: [30, 9340] };
      const cases =
        where === 'first'
          ? [fatal]
          : [
              {},
              {
                payload: camtPayload(lib, minimalCamt()),
                codes: [20, 3040],
                params: ['N'],
              },
              fatal,
            ];
      const { engine } = setup([...cases, { codes: [100] }]);
      await expect(
        engine.statements(NUMBER, '2026-09-01', '2026-09-02'),
      ).rejects.toMatchObject({ code: 'fints_bank_rejected' });
      await engine.close();
    },
  );
  it('rejects repeated continuation marks', async () => {
    const part = {
      payload: camtPayload(lib, minimalCamt()),
      codes: [20, 3040],
      params: ['N'],
    };
    const { engine } = setup([{}, part, part, { codes: [100] }]);
    await expect(
      engine.statements(NUMBER, '2026-09-01', '2026-09-02'),
    ).rejects.toMatchObject({ code: 'fints_protocol_error' });
    await engine.close();
  });
  it('accepts explicit no-transactions but not a missing response', async () => {
    const empty = setup([{}, { codes: [3010] }, { codes: [100] }]);
    expect(
      (await empty.engine.statements(NUMBER, '2026-09-01', '2026-09-02'))
        .rawStatements,
    ).toEqual([]);
    await empty.engine.close();
    const missing = setup([{}, {}, { codes: [100] }]);
    await expect(
      missing.engine.statements(NUMBER, '2026-09-01', '2026-09-02'),
    ).rejects.toMatchObject({ code: 'fints_protocol_error' });
    await missing.engine.close();
  });
  it('does not use native fetch or log bank payloads, including parser errors', async () => {
    const before = libraryLogCalls.length;
    {
      const { engine } = setup([
        {},
        { payload: camtPayload(lib, '<Document><broken>') },
        { codes: [100] },
      ]);
      const result = await engine.statements(
        NUMBER,
        '2026-09-01',
        '2026-09-02',
      );
      expect(result.rawStatements![0].bytes.toString()).toBe(
        '<Document><broken>',
      );
      expect(libraryLogCalls.length).toBe(before);
      await engine.close();
    }
  });
  it('clears config and attempts dialog termination on close', async () => {
    const { engine, config, bodies } = setup([
      { payload: tanPayload(lib), codes: [30] },
      { codes: [100] },
    ]);
    await engine.balance(NUMBER);
    await engine.close();
    expect(bodies.at(-1)).toContain('HKEND');
    expect(config.pin).toBeUndefined();
    expect(config.userId).toBeUndefined();
  });
});
