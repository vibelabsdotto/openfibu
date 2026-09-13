jest.mock('./transport', () => ({
  validateBankEndpoint: jest.fn((url: string) => Promise.resolve(url)),
  createSecureTransport: jest.fn(),
}));
jest.mock('./library', () => ({
  loadLibrary: () => Promise.resolve(loadLibraryTesting()),
}));
import { createFintsSession } from './index';
import { fintsDiagnostic } from './errors';
import { createSecureTransport } from './transport';
import type { FintsAccount, FintsSession, FintsSessionOptions } from './types';
import type { Library } from './engine';
import {
  BANK,
  IBAN,
  NUMBER,
  camtPayload,
  encodeSegment,
  initialParameters,
  minimalCamt,
  response,
  tanPayload,
  loadLibraryTesting,
} from './fixtures.testing';
let lib: Library;
let sessions: FintsSession[];
const options: FintsSessionOptions = {
  bank_id: BANK,
  bank_url: 'https://bank.example.com/fints',
  user_id: 'fixture',
  pin: 'dummy-pin',
  product_id: 'OFFLINE',
  product_version: '1.0',
};
beforeAll(() => {
  lib = loadLibraryTesting();
});
beforeEach(() => {
  sessions = [];
});
afterEach(async () => {
  await Promise.all(sessions.map((session) => session.close()));
  jest.restoreAllMocks();
});
function wire(
  settings: {
    decoupled?: boolean;
    media?: boolean;
    two?: boolean;
    malformed?: boolean;
    challengeOrder?: string;
    neverApprove?: boolean;
    optical?: boolean;
  } = {},
) {
  let initial = true,
    challenged = false;
  const calls: string[] = [];
  const send = jest.fn(async (body: Buffer) => {
    await Promise.resolve();
    const request = lib.Message.decode(
      Buffer.from(body.toString('ascii'), 'base64').toString('latin1'),
    );
    const order: any =
      request.segments.find((s) =>
        ['HKIDN', 'HKSAL', 'HKCAZ', 'HKEND', 'HKTAB'].includes(s.header.segId),
      ) || request.findSegment('HKTAN');
    if (!order) throw new Error('unexpected fixture request');
    const id: string =
      order.header.segId === 'HKTAN' ? order.segId : order.header.segId;
    calls.push(order.header.segId === 'HKTAN' ? `TAN:${id}` : id);
    if (id === 'HKEND') return response(lib, body, '', [100]);
    if (
      settings.challengeOrder === id &&
      ((!challenged && order.header.segId !== 'HKTAN') || settings.neverApprove)
    ) {
      challenged = true;
      return response(lib, body, tanPayload(lib, settings.optical), [
        settings.decoupled ? 3956 : 30,
      ]);
    }
    if (id === 'HKIDN') {
      const payload = initial
        ? initialParameters(
            lib,
            settings.decoupled,
            settings.media,
            settings.two,
          )
        : '';
      initial = false;
      return response(lib, body, payload);
    }
    if (id === 'HKTAB')
      return response(
        lib,
        body,
        encodeSegment(lib, 'HITAB', 5, {
          tanUsage: 0,
          mediaList: ['Phone A', 'Phone B'].map((name) => ({
            class: 'M',
            status: 1,
            secFunc: 900,
            name,
          })),
        }),
      );
    const account = order.account || { iban: IBAN, accountNumber: NUMBER };
    if (id === 'HKSAL')
      return response(
        lib,
        body,
        `HISAL:5:7+${account.iban}:TESTDEFFXXX:${account.accountNumber}::280:${BANK}+Giro+EUR+D:0,10005:EUR:20260901'`,
      );
    if (id === 'HKCAZ') {
      const payload = settings.malformed
        ? '<Document><broken>'
        : minimalCamt('0.10005', account.iban);
      return response(lib, body, camtPayload(lib, payload));
    }
    throw new Error('unhandled fixture order');
  });
  jest
    .mocked(createSecureTransport)
    .mockReturnValue({ send, close: jest.fn() });
  return { send, calls };
}
async function session(extra: Partial<FintsSessionOptions> = {}) {
  const value = await createFintsSession({ ...options, ...extra });
  sessions.push(value);
  return value;
}
async function discover(
  extra: Parameters<typeof wire>[0] = {},
): Promise<FintsAccount[]> {
  wire(extra);
  const value = await session();
  expect((await value.connect()).state).toBe('select_tan_method');
  const result = await value.continue({ tan_method_id: 900 });
  expect(result.state).toBe('accounts_available');
  await value.close();
  return result.accounts!;
}
describe('public FinTS session against offline encoded bank responses', () => {
  it('retains rejection diagnostics through real sync startup and session cleanup', async () => {
    const accounts = await discover();
    const { send } = wire();
    send.mockImplementationOnce(async (body: Buffer) => {
      await Promise.resolve();
      return response(lib, body, '', [9050, 9340]);
    });
    const value = await session({ tan_method_id: 900 });
    const error: unknown = await value
      .sync(accounts, '2026-09-01', '2026-09-02')
      .catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'fints_bank_rejected' });
    expect(fintsDiagnostic(error)).toEqual({
      adapter_reason: 'response_validate',
      adapter_origin: 'adapter_guard',
      bank_return_codes: [9340, 9050],
      request_segments: ['HKIDN', 'HKVVB', 'HKSYN'],
    });
    await expect(value.continue({})).rejects.toMatchObject({
      code: 'fints_closed',
    });
    expect(JSON.stringify(error)).not.toMatch(
      /bank_return_codes|request_segments/,
    );
  });
  it('serializes work and expires idle operations', async () => {
    wire();
    const value = await session();
    const first = value.connect();
    await expect(value.connect()).rejects.toMatchObject({ code: 'fints_busy' });
    await first;
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 601_000);
    await expect(value.continue({ tan_method_id: 900 })).rejects.toMatchObject({
      code: 'fints_expired',
    });
  });
  it('a completed decoupled approval yields a real preview', async () => {
    const accounts = await discover();
    const now = jest.spyOn(Date, 'now');
    let time = 2_000_000;
    now.mockImplementation(() => time);
    wire({ decoupled: true, challengeOrder: 'HKCAZ' });
    const value = await session({ tan_method_id: 900 });
    expect((await value.sync(accounts, '2026-09-01', '2026-09-02')).state).toBe(
      'approval_pending',
    );
    time += 1000;
    expect((await value.continue({})).state).toBe('preview_ready');
  });
  it('selects a method explicitly then re-synchronizes and discovers accounts', async () => {
    const { calls } = wire();
    const value = await session();
    const first = await value.connect();
    expect(first.tan_methods).toEqual([
      { id: 900, name: 'Fixture TAN', decoupled: false },
    ]);
    const done = await value.continue({ tan_method_id: 900 });
    expect(done.state).toBe('accounts_available');
    expect(done.accounts?.[0]).toMatchObject({
      iban: IBAN,
      can_sync: true,
      can_balance: true,
    });
    expect(calls).toEqual(['HKIDN', 'HKEND', 'HKIDN', 'HKEND']);
    expect(done.banking_information).toEqual({ systemId: 'SYSTEM01' });
    expect(JSON.stringify(done)).not.toContain('dummy-pin');
    expect(JSON.stringify(done)).not.toContain('bankMessages');
  });
  it('discovers media and requires explicit selection rather than the first device', async () => {
    wire({ media: true });
    const value = await session();
    await value.connect();
    const media = await value.continue({ tan_method_id: 900 });
    expect(media).toEqual({
      state: 'select_tan_media',
      tan_media: ['Phone A', 'Phone B'],
    });
    const done = await value.continue({ tan_media_name: 'Phone B' });
    expect(done.state).toBe('accounts_available');
    expect(done.selected_tan_media_name).toBe('Phone B');
  });
  it('identifies malformed resynchronization after media selection without leaking its response', async () => {
    const { send } = wire({ media: true, decoupled: true });
    const value = await session();
    await value.connect();
    expect((await value.continue({ tan_method_id: 900 })).state).toBe(
      'select_tan_media',
    );
    const secret = 'SYNTHETIC-PRIVATE-BANK-RESPONSE';
    send.mockResolvedValueOnce(Buffer.from(secret));
    const error: unknown = await value
      .continue({ tan_media_name: 'Phone B' })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'fints_protocol_error' });
    expect(fintsDiagnostic(error)).toEqual({
      adapter_reason: 'response_base64_invalid',
      adapter_origin: 'adapter_guard',
    });
    expect(JSON.stringify(error)).not.toContain(secret);
    expect(JSON.stringify(error)).not.toContain('adapter_reason');
    await expect(value.continue({})).rejects.toMatchObject({
      code: 'fints_closed',
    });
  });
  it.each(['HKSAL', 'HKCAZ'])(
    'continues the actual %s order after typed TAN',
    async (order) => {
      const accounts = await discover();
      const { calls } = wire({ challengeOrder: order });
      const value = await session({ tan_method_id: 900 });
      const first = await value.sync(accounts, '2026-09-01', '2026-09-02');
      expect(first.state).toBe('tan_required');
      const done = await value.continue({ tan: '876543' });
      expect(done.state).toBe('preview_ready');
      expect(done.transactions).toHaveLength(1);
      expect(done.transactions![0].amount_eur).toBe('-0.10005');
      expect(done.balances![0].amount_eur).toBe('-0.10005');
      expect(calls).toContain(`TAN:${order}`);
    },
  );
  it('syncs all selected accounts sequentially, without silently choosing the first', async () => {
    const accounts = await discover({ two: true });
    const { calls } = wire({ two: true });
    const value = await session({ tan_method_id: 900 });
    const done = await value.sync(accounts, '2026-09-01', '2026-09-02');
    expect(done.state).toBe('preview_ready');
    expect(done.transactions).toHaveLength(2);
    expect(done.sources).toHaveLength(2);
    expect(done.balances).toHaveLength(2);
    expect(new Set(done.transactions!.map((row) => row.account_key)).size).toBe(
      2,
    );
    expect(calls.filter((call) => ['HKSAL', 'HKCAZ'].includes(call))).toEqual([
      'HKSAL',
      'HKCAZ',
      'HKSAL',
      'HKCAZ',
    ]);
  });
  it('honors decoupled first and repeat delays and poll limits', async () => {
    const accounts = await discover();
    const now = jest.spyOn(Date, 'now');
    let time = 2_000_000;
    now.mockImplementation(() => time);
    const { send } = wire({
      decoupled: true,
      challengeOrder: 'HKCAZ',
      neverApprove: true,
    });
    const value = await session({ tan_method_id: 900 });
    expect(
      (await value.sync(accounts, '2026-09-01', '2026-09-02')).challenge
        ?.retry_after_ms,
    ).toBe(1000);
    const count = send.mock.calls.length;
    await expect(value.continue({})).rejects.toMatchObject({
      code: 'fints_poll_too_early',
    });
    expect(send).toHaveBeenCalledTimes(count);
    time += 1000;
    expect((await value.continue({})).challenge?.retry_after_ms).toBe(2000);
    time += 2000;
    expect((await value.continue({})).state).toBe('approval_pending');
    time += 2000;
    await expect(value.continue({})).rejects.toMatchObject({
      code: 'fints_poll_limit',
    });
  });
  it('fails closed on malformed statements with sanitized errors', async () => {
    const accounts = await discover();
    wire({ malformed: true });
    const value = await session({ tan_method_id: 900 });
    await expect(
      value.sync(accounts, '2026-09-01', '2026-09-02'),
    ).rejects.toMatchObject({ code: 'fints_parse_error' });
    await expect(value.continue({})).rejects.toMatchObject({
      code: 'fints_closed',
    });
  });
  it('rejects optical challenges instead of interpreting them', async () => {
    const accounts = await discover();
    wire({ challengeOrder: 'HKCAZ', optical: true });
    const value = await session({ tan_method_id: 900 });
    await expect(
      value.sync(accounts, '2026-09-01', '2026-09-02'),
    ).rejects.toMatchObject({ code: 'fints_unsupported_challenge' });
  });
  it('rejects unknown account keys and invalid continuations', async () => {
    const accounts = await discover();
    wire();
    const value = await session({ tan_method_id: 900 });
    await expect(
      value.sync(
        [{ ...accounts[0], account_key: 'foreign' }],
        '2026-09-01',
        '2026-09-02',
      ),
    ).rejects.toMatchObject({ code: 'fints_account_unavailable' });
    wire();
    const other = await session();
    await other.connect();
    await expect(other.continue({ tan: '876543' })).rejects.toMatchObject({
      code: 'fints_invalid_input',
    });
    expect((await other.continue({ tan_method_id: 900 })).state).toBe(
      'accounts_available',
    );
  });
  it('ignores persisted arbitrary config and pins the confirmed endpoint', async () => {
    wire();
    const value = await session({
      banking_information: {
        systemId: 'SYSTEM01',
        pin: 'other',
        bpd: { url: 'http://127.0.0.1/', bankId: '99999999' },
      },
    });
    await value.connect();
    expect(jest.mocked(createSecureTransport)).toHaveBeenLastCalledWith(
      options.bank_url,
      undefined,
    );
    const done = await value.continue({ tan_method_id: 900 });
    expect(done.state).toBe('accounts_available');
  });
});
