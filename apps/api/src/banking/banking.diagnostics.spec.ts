import { HttpException, Logger, type ArgumentsHost } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AuthContext } from '../auth/auth.types';
import { redactValue } from '../common/log-redaction';
import { BankingErrorFilter } from './banking.http';
import { BankingService } from './banking.service';
import type { BankingStore } from './banking.store';
import type { BankingAdapter, Operation } from './banking.types';
import type { FintsSession } from './fints/types';
import { FintsEngine } from './fints/engine';
import {
  encodeSegment,
  loadLibraryTesting,
  response,
} from './fints/fixtures.testing';
import {
  diagnose,
  diagnoseAsync,
  fail,
  fintsDiagnostic,
  rejectBank,
  sanitizedError,
  type FintsDiagnosticReason,
} from './fints/errors';
import { credentialKey, sealCredentials } from './banking.credentials';
import { fintsProvider } from './banking.providers';
import type { InvoicesService } from '../invoices/invoices.service';

const sensitive = 'SYNTHETIC-SECRET-NOT-A-REAL-CREDENTIAL';

/** Real service dispatch/filter paths, entirely offline. No database or bank I/O. */
describe('Banking diagnostic logging boundaries', () => {
  let service: BankingService;
  let warning: jest.SpyInstance;
  let info: jest.SpyInstance;
  let auth: AuthContext;
  let connectionId: string;
  let client: jest.Mocked<FintsSession>;
  let adapter: BankingAdapter;
  let create: jest.MockedFunction<BankingAdapter['create']>;
  const authorize = jest.fn().mockResolvedValue(true);

  beforeEach(() => {
    warning = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    info = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    authorize.mockReset().mockResolvedValue(true);
    auth = {
      tenantId: randomUUID(),
      userId: randomUUID(),
      sessionId: randomUUID(),
      role: 'owner',
      via: 'session',
      email: 'offline@synthetic.invalid',
    };
    connectionId = randomUUID();
    client = {
      connect: jest.fn().mockResolvedValue({
        state: 'select_tan_method',
        tan_methods: [{ id: 920, name: sensitive, decoupled: true }],
      }),
      continue: jest.fn(),
      sync: jest.fn(),
      close: jest.fn().mockResolvedValue(undefined),
    };
    create = jest.fn().mockResolvedValue(client);
    adapter = {
      create,
      validateEndpoint: jest
        .fn()
        .mockResolvedValue('https://bank.invalid/fints'),
    };
    const secret = randomBytes(32).toString('base64');
    const key = credentialKey(secret);
    if (!key.ok) throw new Error('fixture key rejected');
    const store = {
      authorize,
      connection: jest.fn().mockResolvedValue({
        id: connectionId,
        status: 'draft',
        bank_id: '10010010',
        bank_url: 'https://bank.invalid/fints',
        user_id: null,
      }),
      sealedCredentials: jest.fn().mockResolvedValue(
        sealCredentials(key, auth.tenantId, connectionId, {
          user_id: sensitive,
          pin: sensitive,
        }),
      ),
      links: jest.fn().mockResolvedValue([]),
      knownIbans: jest.fn().mockResolvedValue([]),
    } as unknown as BankingStore;
    const config = new ConfigService({
      FINTS_PRODUCT_ID: 'SYNTHETICOFFLINEONLY',
      FINTS_CREDENTIALS_KEY: secret,
    });
    service = new BankingService(
      store,
      config,
      [fintsProvider(config, adapter)],
      {} as unknown as InvoicesService,
    );
  });
  afterEach(() => {
    service.onModuleDestroy();
    jest.restoreAllMocks();
  });
  async function settled(started: Operation): Promise<Operation> {
    for (let attempt = 0; attempt < 50; attempt++) {
      const operation = await service.getOperation(auth, started.id);
      if (operation.state !== 'running') return operation;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    throw new Error('Offline operation did not settle');
  }
  async function start() {
    return service.start(auth, connectionId, { action: 'connect' });
  }
  function assertNoSensitiveLogs() {
    const output = JSON.stringify([warning.mock.calls, info.mock.calls]);
    for (const value of [
      sensitive,
      auth.tenantId,
      auth.userId,
      auth.sessionId,
      connectionId,
      'https://bank.invalid/fints',
    ])
      expect(output).not.toContain(value);
  }
  function filter(error: unknown) {
    const response = {
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({
          body: { pin: sensitive },
          headers: { cookie: sensitive },
          originalUrl: '/v1/banking/' + sensitive,
        }),
      }),
    } as unknown as ArgumentsHost;
    new BankingErrorFilter().catch(error, host);
    return response;
  }

  it('retains a transport code and client-creation stage without logging the error object', async () => {
    create.mockRejectedValueOnce(
      Object.assign(new Error(sensitive), {
        code: 'fints_dns_failed',
        config: { pin: sensitive },
        stack: sensitive,
      }),
    );
    const accepted = await start();
    expect(accepted.state).toBe('running');
    const result = await settled(accepted);
    expect(result.error?.code).toBe('bank_action_failed'); // public contract unchanged
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'banking.operation_failed',
        operation_id: accepted.id,
        stage: 'create_client',
        error_code: 'fints_dns_failed',
      }),
    );
    assertNoSensitiveLogs();
  });

  it('logs real decoded rejection codes, but keeps bank text and diagnostics out of public responses', async () => {
    const lib = loadLibraryTesting();
    const config = lib.FinTSConfig.forFirstTimeUse(
      'OFFLINE',
      '1.0',
      'https://bank.invalid/fints',
      '10020030',
      'fixture-user',
      'fixture-pin',
    );
    const send = jest.fn(async (body: Buffer) => {
      await Promise.resolve();
      return response(
        lib,
        body,
        encodeSegment(lib, 'HIRMS', 2, {
          answers: [
            { code: 9340, text: sensitive, params: ['OFFLINE-BANK-SECRET'] },
          ],
        }),
        [9050],
      );
    });
    const engine = new FintsEngine(lib, config, { send, close: jest.fn() });
    client.connect.mockImplementationOnce(async () => {
      await engine.synchronize();
      throw new Error('Offline fixture expected rejection');
    });
    try {
      const result = await settled(await start());
      expect(result.state).toBe('failed');
      const expected = {
        event: 'banking.operation_failed',
        error_code: 'fints_bank_rejected',
        stage: 'connect',
        adapter_reason: 'response_validate',
        adapter_origin: 'adapter_guard',
        bank_return_codes: [9340, 9050],
        request_segments: ['HKIDN', 'HKVVB', 'HKSYN'],
      };
      expect(warning).toHaveBeenCalledWith(expect.objectContaining(expected));
      // Also preserve the safe projection through the shared redaction helper.
      expect(redactValue(warning.mock.calls[0][0])).toMatchObject(expected);
      expect(JSON.stringify(result)).not.toMatch(
        /bank_return_codes|request_segments|adapter_/,
      );
      expect(send).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warning.mock.calls)).not.toMatch(
        /fixture-user|fixture-pin|OFFLINE-BANK-SECRET/,
      );
      assertNoSensitiveLogs();
    } finally {
      await engine.close();
    }
  });

  function rejection(codes: readonly unknown[], segments: readonly unknown[]) {
    try {
      rejectBank(codes, segments);
    } catch (error) {
      return error;
    }
  }

  it('does not coerce bank codes or accept unknown request names', () => {
    const coercion = jest.fn(() => {
      throw new Error(sensitive);
    });
    const invalid = { toString: coercion, valueOf: coercion, toJSON: coercion };
    const error = rejection(
      [
        9340,
        9340,
        0,
        9999,
        '9050',
        sensitive,
        -1,
        10000,
        9.5,
        NaN,
        Infinity,
        null,
        invalid,
      ],
      [
        'HKCAZ',
        'HKTAN',
        'HKCAZ',
        'HK' + sensitive,
        sensitive,
        'HKCCS',
        invalid,
      ],
    );
    expect(fintsDiagnostic(error)).toEqual({
      adapter_reason: 'response_validate',
      adapter_origin: 'adapter_guard',
      bank_return_codes: [9999, 9340, 0],
      request_segments: ['HKCAZ', 'HKTAN'],
    });
    expect(coercion).not.toHaveBeenCalled();
    expect(error).not.toHaveProperty('cause');
  });

  it('bounds diagnostic codes, prioritizes errors and reports truncation', () => {
    const error = rejection(
      [...Array.from({ length: 60 }, (_, i) => i), 9340],
      ['HKCAZ'],
    );
    const diagnostic = fintsDiagnostic(error);
    expect(diagnostic.bank_return_codes).toHaveLength(32);
    expect(diagnostic.bank_return_codes?.[0]).toBe(9340);
    expect(diagnostic.bank_return_codes_truncated).toBe(true);
  });

  it('copies diagnostic arrays at capture and projection through nested catches', async () => {
    const codes = [9340];
    const segments = ['HKCAZ'];
    const error = rejection(codes, segments);
    codes[0] = 9050;
    segments[0] = sensitive;
    const copy = fintsDiagnostic(error);
    copy.bank_return_codes?.push(9999);
    copy.request_segments?.push(sensitive);
    const final = await diagnoseAsync('session_work', async () => {
      await Promise.resolve();
      throw sanitizedError(error, 'dialog_start');
    }).catch((failure: unknown) => failure);
    expect(fintsDiagnostic(final)).toEqual({
      adapter_reason: 'response_validate',
      adapter_origin: 'adapter_guard',
      bank_return_codes: [9340],
      request_segments: ['HKCAZ'],
    });
    expect(JSON.stringify(final)).not.toMatch(
      /bank_return_codes|request_segments/,
    );
  });

  it('records continuation stage and protocol code before the public generic mapping', async () => {
    const initial = await settled(await start());
    expect(initial.state).toBe('select_tan_method');
    client.continue.mockRejectedValueOnce(
      Object.assign(new Error(sensitive), { code: 'fints_protocol_error' }),
    );
    const accepted = await service.continue(auth, initial.id, {
      tan_method_id: 920,
    });
    expect((await settled(accepted)).state).toBe('failed');
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'banking.operation_failed',
        operation_id: initial.id,
        stage: 'select_tan_method',
        error_code: 'fints_protocol_error',
      }),
    );
    assertNoSensitiveLogs();
  });

  it('records TAN submission failure without emitting the submitted TAN or challenge', async () => {
    client.connect.mockResolvedValueOnce({
      state: 'tan_required',
      challenge: { text: sensitive, decoupled: false, retry_after_ms: 0 },
    });
    const initial = await settled(await start());
    client.continue.mockRejectedValueOnce(
      Object.assign(new Error(sensitive), {
        code: 'fints_bank_rejected',
        tan: sensitive,
      }),
    );
    await settled(await service.continue(auth, initial.id, { tan: sensitive }));
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: 'tan_required',
        error_code: 'fints_bank_rejected',
      }),
    );
    assertNoSensitiveLogs();
  });

  it('logs the exact adapter marker after media selection, but never includes it in the public operation', async () => {
    const media = 'SYNTHETIC-PRIVATE-DEVICE-NAME';
    client.connect.mockResolvedValueOnce({
      state: 'select_tan_media',
      tan_media: [media],
    });
    const initial = await settled(await start());
    client.continue.mockImplementationOnce(() =>
      diagnoseAsync('dialog_start', async () => {
        await Promise.resolve();
        fail('fints_protocol_error', 'challenge_reference_missing');
      }),
    );
    const result = await settled(
      await service.continue(auth, initial.id, { tan_media_name: media }),
    );
    expect(result.state).toBe('failed');
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({
        operation_id: initial.id,
        stage: 'select_tan_media',
        error_code: 'fints_protocol_error',
        adapter_reason: 'challenge_reference_missing',
        adapter_origin: 'adapter_guard',
      }),
    );
    expect(JSON.stringify(result)).not.toContain('adapter_');
    expect(JSON.stringify(result)).not.toContain('challenge_reference_missing');
    expect(JSON.stringify([warning.mock.calls, info.mock.calls])).not.toContain(
      media,
    );
    assertNoSensitiveLogs();
  });

  it('retains the original unexpected-exception marker through nested sanitization', async () => {
    const error: unknown = await diagnoseAsync('dialog_start', async () => {
      await Promise.resolve();
      return diagnose('segment_decode', () => {
        throw Object.assign(new Error(sensitive), {
          body: sensitive,
          stack: sensitive,
        });
      });
    }).catch((value: unknown) => sanitizedError(value));
    expect(fintsDiagnostic(error)).toEqual({
      adapter_reason: 'segment_decode',
      adapter_origin: 'unexpected_exception',
    });
    client.connect.mockRejectedValueOnce(error);
    await settled(await start());
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining(fintsDiagnostic(error)),
    );
    expect(JSON.stringify(error)).not.toContain(sensitive);
    expect(error).not.toHaveProperty('cause');
    assertNoSensitiveLogs();
  });

  it('does not trust spoofed diagnostic properties or accessors on external errors', async () => {
    const accessor = jest.fn(() => {
      throw new Error(sensitive);
    });
    const error = Object.assign(new Error(sensitive), {
      code: 'fints_protocol_error',
      adapter_reason: sensitive,
      adapter_origin: sensitive,
      bank_return_codes: [9340],
      request_segments: ['HKIDN'],
    });
    Object.defineProperty(error, 'diagnostic', { get: accessor });
    expect(fintsDiagnostic(error)).toEqual({});
    client.connect.mockRejectedValueOnce(error);
    await settled(await start());
    expect(accessor).not.toHaveBeenCalled();
    expect(warning.mock.calls[0][0]).not.toHaveProperty('adapter_reason');
    assertNoSensitiveLogs();
  });

  it('rejects arbitrary markers even when a caller bypasses TypeScript', () => {
    const error = sanitizedError(
      new Error(sensitive),
      sensitive as FintsDiagnosticReason,
    );
    expect(fintsDiagnostic(error)).toEqual({});
    expect(JSON.stringify(error)).not.toContain(sensitive);
  });

  it('returns a copy of private diagnostics and never overwrites the first marker', () => {
    const error = sanitizedError(new Error(sensitive), 'segment_decode');
    const projection = fintsDiagnostic(error);
    projection.adapter_reason = 'dialog_start';
    sanitizedError(error, 'session_work');
    expect(fintsDiagnostic(error)).toEqual({
      adapter_reason: 'segment_decode',
      adapter_origin: 'unexpected_exception',
    });
    expect(JSON.stringify(error)).not.toContain('adapter_');
  });

  it('distinguishes result validation from bank I/O and keeps GET silent', async () => {
    client.connect.mockResolvedValueOnce({
      state: 'accounts_available',
      accounts: [],
    });
    const result = await settled(await start());
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: 'apply_result',
        error_code: 'bank_result_invalid',
      }),
    );
    const before = [warning.mock.calls.length, info.mock.calls.length];
    await service.getOperation(auth, result.id);
    expect([warning.mock.calls.length, info.mock.calls.length]).toEqual(before);
    assertNoSensitiveLogs();
  });

  it('logs the safe HTTP failure without changing its response or reading request data', () => {
    const response = filter(
      new HttpException(
        { error: 'invalid_tan_method', message: 'Ungültige Auswahl.' },
        422,
      ),
    );
    expect(response.status).toHaveBeenCalledWith(422);
    expect(response.json).toHaveBeenCalledWith({
      error: 'invalid_tan_method',
      message: 'Ungültige Auswahl.',
    });
    expect(warning).toHaveBeenCalledWith({
      event: 'banking.http_failed',
      stage: 'http_request',
      http_status: 422,
      error_code: 'invalid_tan_method',
    });
    assertNoSensitiveLogs();
  });

  it('logs only an allowlisted SQLSTATE from a wrapped database error', () => {
    const cause = Object.assign(new Error(sensitive), {
      code: '23505',
      detail: sensitive,
    });
    const response = filter(new Error(sensitive, { cause }));
    expect(response.status).toHaveBeenCalledWith(409);
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({ error_code: '23505', http_status: 409 }),
    );
    assertNoSensitiveLogs();
  });

  it.each(['fints_' + sensitive, sensitive, 'password', '__proto__'])(
    'does not accept arbitrary code strings: %s',
    async (code) => {
      client.connect.mockRejectedValueOnce(
        Object.assign(new Error(sensitive), { code, stack: sensitive }),
      );
      await settled(await start());
      expect(warning).toHaveBeenCalledWith(
        expect.objectContaining({
          error_code: 'unclassified_error',
          stage: 'connect',
        }),
      );
      assertNoSensitiveLogs();
    },
  );

  it('does not serialize or inspect free-text messages while producing diagnostics', () => {
    const message = jest.fn(() => {
      throw new Error(sensitive);
    });
    const toJSON = jest.fn(() => {
      throw new Error(sensitive);
    });
    const error = { code: 'fints_protocol_error', toJSON };
    Object.defineProperty(error, 'message', { get: message });
    filter(error);
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({
        error_code: 'fints_protocol_error',
        http_status: 500,
      }),
    );
    expect(message).not.toHaveBeenCalled();
    expect(toJSON).not.toHaveBeenCalled();
    assertNoSensitiveLogs();
  });
});
