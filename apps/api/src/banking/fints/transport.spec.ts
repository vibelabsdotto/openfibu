import { lookup, type LookupAddress, type LookupAllOptions } from 'node:dns';
import { EventEmitter } from 'node:events';
import {
  type ClientRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
} from 'node:http';
import { request, type RequestOptions } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { Duplex } from 'node:stream';
import {
  checkServerIdentity,
  type ConnectionOptions,
  type TLSSocket,
} from 'node:tls';
import { createSecureTransport, validateBankEndpoint } from './transport';

// Only these two I/O boundaries are mocked. No bank, resolver, port or service is
// contacted. A separate test runs real https.request up to a mocked tls.connect.
jest.mock('node:dns', () => ({ lookup: jest.fn() }));
jest.mock('node:https', () => ({ request: jest.fn() }));

type DnsCallback = (
  error: NodeJS.ErrnoException | null,
  addresses: LookupAddress[],
) => void;
const dnsMock = lookup as unknown as jest.MockedFunction<
  (hostname: string, options: LookupAllOptions, callback: DnsCallback) => void
>;
const requestMock = request as unknown as jest.MockedFunction<
  (
    options: RequestOptions,
    callback: (response: IncomingMessage) => void,
  ) => ClientRequest
>;
const ENDPOINT = 'https://bank.example.com/fints?version=3';
const PUBLIC_V4 = '93.184.216.34';
const PUBLIC_V6 = '2001:4860:4860::8888';
const BODY = Buffer.from('offline synthetic FinTS bytes');
const MAX_REQUEST = 2 * 1024 * 1024;
const MAX_RESPONSE = 12 * 1024 * 1024;

class FakeRequest extends EventEmitter {
  end = jest.fn(() => this);
  destroy = jest.fn(() => this);
}
class FakeResponse extends EventEmitter {
  complete = true;
  destroy = jest.fn(() => this);
  constructor(
    readonly statusCode = 200,
    readonly headers: IncomingHttpHeaders = {},
  ) {
    super();
  }
}
interface Exchange {
  options: RequestOptions;
  req: FakeRequest;
  respond: (response: IncomingMessage) => void;
}
let exchanges: Exchange[];
let transports: ReturnType<typeof createSecureTransport>[];

function dnsAnswers(...addresses: string[]): void {
  dnsMock.mockImplementation((_hostname, _options, callback) => {
    callback(
      null,
      addresses.map((address) => ({ address, family: isIP(address) })),
    );
  });
}
function open(endpoint = ENDPOINT, signal?: AbortSignal) {
  const transport = createSecureTransport(endpoint, signal);
  transports.push(transport);
  return transport;
}
async function started(): Promise<Exchange> {
  await Promise.resolve();
  expect(exchanges.length).toBeGreaterThan(0);
  return exchanges[exchanges.length - 1];
}
function respond(
  exchange: Exchange,
  status = 200,
  headers: IncomingHttpHeaders = {},
): FakeResponse {
  const response = new FakeResponse(status, headers);
  exchange.respond(response as unknown as IncomingMessage);
  return response;
}
function succeed(exchange: Exchange, bytes = Buffer.from('response')): void {
  const response = respond(exchange);
  response.emit('data', bytes);
  response.emit('end');
}
async function rejection(
  promise: Promise<unknown>,
): Promise<Error & { code: string }> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error as Error & { code: string };
  }
  throw new Error('Expected a rejection');
}

beforeEach(() => {
  jest.useFakeTimers();
  dnsMock.mockReset();
  requestMock.mockReset();
  exchanges = [];
  transports = [];
  dnsAnswers(PUBLIC_V4);
  requestMock.mockImplementation((options, callback) => {
    const req = new FakeRequest();
    exchanges.push({ options, req, respond: callback });
    return req as unknown as ClientRequest;
  });
});
afterEach(() => {
  for (const transport of transports) transport.close();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('endpoint validation and public address policy', () => {
  it.each([
    '',
    'not a URL',
    'http://bank.example.com/fints',
    '//bank.example.com/fints',
    'https:bank.example.com',
    'file:///etc/passwd',
    'https://user:secret@bank.example.com',
    'https://user@bank.example.com',
    'https://@bank.example.com',
    'https://:@bank.example.com',
    'https://bank.example.com/#secret',
    'https://bank.example.com/#',
    'https://bank.example.com:8443/',
    'https://bank.example.com:80/',
    'https://bank.example.com:0/',
    ' https://bank.example.com/',
    'https://bank.example.com/ ',
    'https://bank.example.com/\nsecret',
    'https://bank.example.com/\tsecret',
    'https://bank.example.com/\x00secret',
    'https://bank.example.com\\@other.example.com/',
    'https://[fe80::1%25lo0]/',
  ])('rejects unsafe URL syntax %j without DNS or HTTP', async (url) => {
    await expect(validateBankEndpoint(url)).rejects.toMatchObject({
      code: 'fints_invalid_endpoint',
    });
    expect(() => open(url)).toThrow();
    expect(dnsMock).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it.each([
    'localhost',
    'localhost.',
    'bank.LOCALHOST.',
    'metadata',
    'bank.local',
    'bank.localdomain',
    'bank.internal',
    'bank.intranet',
    'bank.lan',
    'bank.home',
    'bank.home.arpa',
    'bank.invalid',
    'bank.test',
    'bank.example',
    'bank.onion',
    'bank.alt',
    'bank..example.com',
    'bank_name.example.com',
    '-bank.example.com',
    'bank-.example.com',
  ])(
    'rejects local/reserved/invalid hostname %s before lookup',
    async (hostname) => {
      await expect(
        validateBankEndpoint(`https://${hostname}/`),
      ).rejects.toMatchObject({
        code: 'fints_endpoint_forbidden',
      });
      expect(dnsMock).not.toHaveBeenCalled();
      expect(requestMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    '0.0.0.0',
    '0.255.255.255',
    '10.0.0.0',
    '10.255.255.255',
    '100.64.0.0',
    '100.127.255.255',
    '127.0.0.1',
    '127.255.255.255',
    '168.63.129.16',
    '169.254.0.0',
    '169.254.169.254',
    '169.254.255.255',
    '172.16.0.0',
    '172.31.255.255',
    '192.0.0.0',
    '192.0.0.9',
    '192.0.0.255',
    '192.0.2.1',
    '192.31.196.1',
    '192.52.193.1',
    '192.88.99.2',
    '192.168.0.0',
    '192.168.255.255',
    '192.175.48.1',
    '198.18.0.0',
    '198.19.255.255',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.0',
    '239.255.255.255',
    '240.0.0.0',
    '255.255.255.255',
    '::',
    '::1',
    '::127.0.0.1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:93.184.216.34',
    '::ffff:0:127.0.0.1',
    '64:ff9b::7f00:1',
    '64:ff9b:1::1',
    '100::1',
    '100:0:0:1::1',
    '2000::1',
    '2001::1',
    '2001:1::1',
    '2001:2::1',
    '2001:3::1',
    '2001:4:112::1',
    '2001:10::1',
    '2001:20::1',
    '2001:30::1',
    '2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff',
    '2001:db8::1',
    '2001:1000::1',
    '2001:4e00::1',
    '2001:6000::1',
    '2001:c000::1',
    '2002:7f00:1::1',
    '2003:4000::1',
    '2010::1',
    '2500::1',
    '2620:4f:8000::1',
    '2700::1',
    '2d00::1',
    '3000::1',
    '3ffe::1',
    '3fff::1',
    '3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff',
    '4000::1',
    '5f00::1',
    'fc00::1',
    'fd00:ec2::254',
    'fe80::1',
    'febf:ffff::1',
    'fec0::1',
    'ff02::1',
  ])(
    'rejects special/reserved %s both literally and in DNS',
    async (address) => {
      const host = isIP(address) === 6 ? `[${address}]` : address;
      await expect(
        validateBankEndpoint(`https://${host}/`),
      ).rejects.toMatchObject({
        code: 'fints_endpoint_forbidden',
      });
      expect(dnsMock).not.toHaveBeenCalled();
      dnsAnswers(address);
      await expect(validateBankEndpoint(ENDPOINT)).rejects.toMatchObject({
        code: 'fints_endpoint_forbidden',
      });
      await expect(open().send(BODY)).rejects.toMatchObject({
        code: 'fints_endpoint_forbidden',
      });
      expect(requestMock).not.toHaveBeenCalled();
    },
  );

  it.each(['127.1', '2130706433', '0x7f000001', '0177.0.0.1', '127.0.0.1.'])(
    'checks normalized IPv4 spellings %s',
    async (host) => {
      await expect(
        validateBankEndpoint(`https://${host}/`),
      ).rejects.toMatchObject({
        code: 'fints_endpoint_forbidden',
      });
      expect(dnsMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    PUBLIC_V4,
    '1.1.1.1',
    '100.63.255.255',
    '100.128.0.0',
    '172.15.255.255',
    '172.32.0.0',
    '192.0.1.1',
    '198.17.255.255',
    '198.20.0.0',
    PUBLIC_V6,
    '2001:200::1',
    '2001:1200::1',
    '2001:8000::1',
    '2001:bfff::1',
    '2003:3fff::1',
    '2400::1',
    '2410::1',
    '2606:4700:4700::1111',
    '2610::1',
    '2620::1',
    '2630::1',
    '2800::1',
    '2a00::1',
    '2a10::1',
    '2c00::1',
  ])(
    'accepts public %s without literal-address DNS queries',
    async (address) => {
      const host = isIP(address) === 6 ? `[${address}]` : address;
      const url = `https://${host}/fints`;
      await expect(validateBankEndpoint(url)).resolves.toBe(url);
      expect(dnsMock).not.toHaveBeenCalled();
      dnsAnswers(address);
      await expect(validateBankEndpoint(ENDPOINT)).resolves.toBe(ENDPOINT);
      expect(requestMock).not.toHaveBeenCalled();
    },
  );

  it('canonicalizes the URL and resolves an absolute name without bank contact', async () => {
    await expect(
      validateBankEndpoint('HTTPS://BANK.EXAMPLE.COM:443/fints?x=%23'),
    ).resolves.toBe('https://bank.example.com/fints?x=%23');
    expect(dnsMock).toHaveBeenCalledWith(
      'bank.example.com.',
      { all: true, verbatim: true },
      expect.any(Function),
    );
    expect(requestMock).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([
    [
      { address: PUBLIC_V4, family: 4 },
      { address: '10.0.0.1', family: 4 },
    ],
    [
      { address: PUBLIC_V4, family: 4 },
      { address: '::1', family: 6 },
    ],
    [
      { address: '10.0.0.1', family: 4 },
      { address: PUBLIC_V6, family: 6 },
    ],
    [{ address: 'not-an-ip', family: 4 }],
    [{ address: PUBLIC_V4, family: 6 }],
    [{ address: `${PUBLIC_V6}%lo0`, family: 6 }],
  ])(
    'fails closed for mixed or malformed DNS answer %#',
    async (...addresses) => {
      dnsMock.mockImplementation((_host, _options, callback) =>
        callback(null, addresses),
      );
      await expect(open().send(BODY)).rejects.toMatchObject({
        code: 'fints_endpoint_forbidden',
      });
      expect(requestMock).not.toHaveBeenCalled();
    },
  );

  it('sanitizes DNS failures, including synchronous failures and empty answers', async () => {
    for (const mode of ['callback', 'throw', 'empty']) {
      dnsMock.mockImplementation((_host, _options, callback) => {
        if (mode === 'throw') throw new Error('private URL and PIN');
        callback(
          mode === 'callback' ? new Error('private URL and PIN') : null,
          [],
        );
      });
      const error = await rejection(validateBankEndpoint(ENDPOINT));
      expect(error.code).toBe('fints_dns_failed');
      expect(error.message).not.toMatch(/private|PIN|example/);
      expect(error).not.toHaveProperty('cause');
    }
    expect(requestMock).not.toHaveBeenCalled();
  });
});

describe('per-connection DNS pinning and TLS', () => {
  it('keeps Node certificate hostname verification and sanitizes its errors', async () => {
    const pending = open().send(BODY);
    const exchange = await started();
    const certificate = {
      subjectaltname: 'DNS:other.example.com',
    } as Parameters<NonNullable<RequestOptions['checkServerIdentity']>>[1];
    const mismatch = exchange.options.checkServerIdentity!(
      'bank.example.com',
      certificate,
    );
    expect(mismatch).toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
    exchange.req.emit('error', mismatch);
    const error = await rejection(pending);
    expect(error.code).toBe('fints_transport_failed');
    expect(error.message).not.toContain('example.com');
    expect(error).not.toHaveProperty('cause');
  });

  it('pins one verified answer in the actual request options, not just validation', async () => {
    dnsAnswers(PUBLIC_V4, PUBLIC_V6);
    const pending = open().send(BODY);
    const exchange = await started();
    expect(exchange.options).toMatchObject({
      protocol: 'https:',
      hostname: 'bank.example.com',
      port: 443,
      method: 'POST',
      path: '/fints?version=3',
      agent: false,
      family: 4,
      autoSelectFamily: false,
      servername: 'bank.example.com',
      rejectUnauthorized: true,
      checkServerIdentity,
      minVersion: 'TLSv1.2',
      maxHeaderSize: 16 * 1024,
      insecureHTTPParser: false,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': BODY.length,
        'Accept-Encoding': 'identity',
        Connection: 'close',
      },
    });
    expect(exchange.req.end).toHaveBeenCalledWith(BODY);
    // A rebind after resolution cannot influence the actual TLS lookup callback.
    dnsAnswers('127.0.0.1');
    const pin = exchange.options.lookup!;
    const single = jest.fn();
    const all = jest.fn();
    pin('bank.example.com', { family: 4 }, single);
    pin('bank.example.com', { all: true }, all);
    expect(single).toHaveBeenCalledWith(null, PUBLIC_V4, 4);
    expect(all).toHaveBeenCalledWith(null, [{ address: PUBLIC_V4, family: 4 }]);
    expect(dnsMock).toHaveBeenCalledTimes(1);
    const wrongHost = jest.fn();
    pin('other.example.com', {}, wrongHost);
    expect(wrongHost.mock.calls[0][0]).toMatchObject({
      code: 'fints_endpoint_forbidden',
    });
    succeed(exchange);
    await expect(pending).resolves.toEqual(Buffer.from('response'));
    expect(jest.getTimerCount()).toBe(0);
  });

  it('rechecks DNS after validation and after each completed connection', async () => {
    await validateBankEndpoint(ENDPOINT);
    dnsAnswers('169.254.169.254');
    const transport = open();
    await expect(transport.send(BODY)).rejects.toMatchObject({
      code: 'fints_endpoint_forbidden',
    });
    expect(requestMock).not.toHaveBeenCalled();
    dnsAnswers(PUBLIC_V4);
    const first = transport.send(BODY);
    const firstExchange = await started();
    succeed(firstExchange);
    await first;
    dnsAnswers(PUBLIC_V6);
    const second = transport.send(BODY);
    const secondExchange = await started();
    expect(secondExchange).not.toBe(firstExchange);
    expect(secondExchange.options).toMatchObject({ family: 6, agent: false });
    const callback = jest.fn();
    secondExchange.options.lookup!('bank.example.com', {}, callback);
    expect(callback).toHaveBeenCalledWith(null, PUBLIC_V6, 6);
    succeed(secondExchange);
    await second;
    dnsAnswers('10.0.0.1');
    await expect(transport.send(BODY)).rejects.toMatchObject({
      code: 'fints_endpoint_forbidden',
    });
    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(dnsMock).toHaveBeenCalledTimes(5);
  });

  it.each([PUBLIC_V4, PUBLIC_V6])(
    'supports verified literal %s without SNI or DNS',
    async (address) => {
      const hostname = isIP(address) === 6 ? `[${address}]` : address;
      const pending = open(`https://${hostname}/fints`).send(BODY);
      const exchange = await started();
      expect(exchange.options).toMatchObject({
        hostname: address,
        servername: '',
        rejectUnauthorized: true,
        checkServerIdentity,
      });
      expect(dnsMock).not.toHaveBeenCalled();
      succeed(exchange);
      await pending;
    },
  );

  it('passes the pin and certificate verification to real Node HTTPS TLS creation', async () => {
    // Node's internal nextTick queue is not driven by Jest's fake timers.
    jest.useRealTimers();
    const tls = jest.requireActual<typeof import('node:tls')>('node:tls');
    const https = jest.requireActual<typeof import('node:https')>('node:https');
    // No real socket is created. This tests Node's HTTPS -> TLS option forwarding.
    const socket = Object.assign(
      new Duplex({
        read() {},
        write(_chunk, _encoding, callback) {
          callback();
        },
      }),
      { encrypted: true, authorized: true },
    );
    const connect = jest
      .spyOn(tls, 'connect')
      .mockReturnValue(socket as unknown as TLSSocket);
    requestMock.mockImplementation(https.request);
    const controller = new AbortController();
    const pending = open(ENDPOINT, controller.signal).send(BODY);
    await Promise.resolve();
    expect(connect).toHaveBeenCalledTimes(1);
    const options = connect.mock.calls[0][0] as unknown as ConnectionOptions & {
      autoSelectFamily: boolean;
    };
    expect(options).toMatchObject({
      host: 'bank.example.com',
      port: 443,
      servername: 'bank.example.com',
      rejectUnauthorized: true,
      checkServerIdentity,
      minVersion: 'TLSv1.2',
      family: 4,
      autoSelectFamily: false,
    });
    const callback = jest.fn();
    (options.lookup as LookupFunction)(
      'bank.example.com',
      { all: true },
      callback,
    );
    expect(callback).toHaveBeenCalledWith(null, [
      { address: PUBLIC_V4, family: 4 },
    ]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'fints_aborted' });
    expect(socket.destroyed).toBe(true);
  });
});

describe('HTTP response and request bounds', () => {
  it('rejects non-Buffer runtime input before I/O', async () => {
    await expect(
      open().send('secret' as unknown as Buffer),
    ).rejects.toMatchObject({
      code: 'fints_transport_failed',
    });
    expect(dnsMock).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it.each([300, 301, 302, 303, 304, 307, 308, 399])(
    'rejects HTTP %i without following Location',
    async (status) => {
      const pending = open().send(BODY);
      const exchange = await started();
      const response = respond(exchange, status, {
        location: 'https://127.0.0.1/?PIN=secret',
      });
      const error = await rejection(pending);
      expect(error.code).toBe('fints_redirect_rejected');
      expect(error.message).not.toMatch(/secret|127|PIN/);
      expect(response.destroy).toHaveBeenCalledTimes(1);
      expect(exchange.req.destroy).toHaveBeenCalledTimes(1);
      expect(requestMock).toHaveBeenCalledTimes(1);
      expect(dnsMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([0, 199, 400, 401, 403, 429, 500, 503])(
    'rejects unsuccessful HTTP %i',
    async (status) => {
      const pending = open().send(BODY);
      respond(await started(), status);
      await expect(pending).rejects.toMatchObject({ code: 'fints_http_error' });
    },
  );

  it('rejects requests above 2 MiB before DNS or HTTPS', async () => {
    await expect(
      open().send(Buffer.alloc(MAX_REQUEST + 1)),
    ).rejects.toMatchObject({ code: 'fints_request_too_large' });
    expect(dnsMock).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('accepts exactly 2 MiB request and 12 MiB response with byte fidelity', async () => {
    const body = Buffer.alloc(MAX_REQUEST, 0xa5);
    const pending = open().send(body);
    const exchange = await started();
    expect(exchange.req.end).toHaveBeenCalledWith(body);
    const response = respond(exchange, 200, {
      'content-length': String(MAX_RESPONSE),
    });
    const part = Buffer.alloc(MAX_RESPONSE / 2, 0xf3);
    response.emit('data', part);
    response.emit('data', part);
    response.emit('end');
    const result = await pending;
    expect(result.length).toBe(MAX_RESPONSE);
    expect(result.equals(Buffer.alloc(MAX_RESPONSE, 0xf3))).toBe(true);
  });

  it.each([undefined, '1'])(
    'bounds streamed bytes even with content-length %s',
    async (length) => {
      const pending = open().send(BODY);
      const exchange = await started();
      const response = respond(
        exchange,
        200,
        length ? { 'content-length': length } : {},
      );
      response.emit('data', Buffer.alloc(MAX_RESPONSE));
      response.emit('data', Buffer.from('x'));
      response.emit('end');
      await expect(pending).rejects.toMatchObject({
        code: 'fints_response_too_large',
      });
      expect(response.destroy).toHaveBeenCalledTimes(1);
      expect(exchange.req.destroy).toHaveBeenCalledTimes(1);
    },
  );

  it.each([String(MAX_RESPONSE + 1), '999999999999999999999999999999'])(
    'rejects excessive declared response size %s before reading',
    async (length) => {
      const pending = open().send(BODY);
      const response = respond(await started(), 200, {
        'content-length': length,
      });
      await expect(pending).rejects.toMatchObject({
        code: 'fints_response_too_large',
      });
      expect(response.listenerCount('data')).toBe(0);
      expect(response.destroy).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['-1', '12x', '1e3', ''])(
    'rejects invalid content-length %j',
    async (length) => {
      const pending = open().send(BODY);
      respond(await started(), 200, { 'content-length': length });
      await expect(pending).rejects.toMatchObject({ code: 'fints_http_error' });
    },
  );

  it.each(['aborted', 'close', 'error', 'incomplete'])(
    'rejects truncated or broken response: %s',
    async (event) => {
      const pending = open().send(BODY);
      const response = respond(await started());
      response.emit('data', Buffer.from('partial response with PIN=secret'));
      if (event === 'incomplete') {
        response.complete = false;
        response.emit('end');
      } else response.emit(event, new Error('raw secret'));
      const error = await rejection(pending);
      expect(error.code).toBe('fints_transport_failed');
      expect(error.message).not.toContain('secret');
    },
  );

  it.each(['error', 'close', 'throw'])(
    'sanitizes low-level request failure %s',
    async (event) => {
      if (event === 'throw')
        requestMock.mockImplementation(() => {
          throw new Error('secret');
        });
      const pending = open().send(BODY);
      if (event !== 'throw')
        (await started()).req.emit(event, new Error('secret'));
      const error = await rejection(pending);
      expect(error.code).toBe('fints_transport_failed');
      expect(error.message).not.toContain('secret');
      expect(error).not.toHaveProperty('cause');
    },
  );
});

describe('absolute deadline, cancellation and cleanup', () => {
  it('does not write a body if a request construction hook cancels synchronously', async () => {
    const controller = new AbortController();
    const req = new FakeRequest();
    requestMock.mockImplementation(() => {
      controller.abort('PIN=secret');
      return req as unknown as ClientRequest;
    });
    await expect(
      open(ENDPOINT, controller.signal).send(BODY),
    ).rejects.toMatchObject({
      code: 'fints_aborted',
    });
    expect(req.end).not.toHaveBeenCalled();
    expect(req.destroy).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('closing before the first send prevents all DNS and HTTPS', async () => {
    const transport = open();
    transport.close();
    await expect(transport.send(BODY)).rejects.toMatchObject({
      code: 'fints_transport_closed',
    });
    expect(dnsMock).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('times out endpoint validation during DNS and ignores its late callback', async () => {
    let callback!: DnsCallback;
    dnsMock.mockImplementation((_host, _options, cb) => {
      callback = cb;
    });
    const pending = rejection(validateBankEndpoint(ENDPOINT));
    await jest.advanceTimersByTimeAsync(30_000);
    expect((await pending).code).toBe('fints_timeout');
    callback(null, [{ address: PUBLIC_V4, family: 4 }]);
    expect(requestMock).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('times out a send stuck in DNS without making a late request', async () => {
    let callback!: DnsCallback;
    dnsMock.mockImplementation((_host, _options, cb) => {
      callback = cb;
    });
    const pending = rejection(open().send(BODY));
    await jest.advanceTimersByTimeAsync(30_000);
    expect((await pending).code).toBe('fints_timeout');
    callback(null, [{ address: PUBLIC_V4, family: 4 }]);
    await Promise.resolve();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('shares one 30s deadline across DNS and the TLS/HTTP connection', async () => {
    let callback!: DnsCallback;
    dnsMock.mockImplementation((_host, _options, cb) => {
      callback = cb;
    });
    const pending = rejection(open().send(BODY));
    await jest.advanceTimersByTimeAsync(29_000);
    callback(null, [{ address: PUBLIC_V4, family: 4 }]);
    const exchange = await started();
    await jest.advanceTimersByTimeAsync(999);
    expect(exchange.req.destroy).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect((await pending).code).toBe('fints_timeout');
    expect(exchange.req.destroy).toHaveBeenCalledTimes(1);
  });

  it('does not extend the deadline when response bytes keep arriving', async () => {
    const pending = rejection(open().send(BODY));
    const exchange = await started();
    const response = respond(exchange);
    await jest.advanceTimersByTimeAsync(20_000);
    response.emit('data', Buffer.from('first'));
    await jest.advanceTimersByTimeAsync(9_999);
    response.emit('data', Buffer.from('second'));
    await jest.advanceTimersByTimeAsync(1);
    expect((await pending).code).toBe('fints_timeout');
    expect(response.destroy).toHaveBeenCalledTimes(1);
    expect(exchange.req.destroy).toHaveBeenCalledTimes(1);
  });

  it('rejects an already aborted caller without I/O or exposing the reason', async () => {
    const controller = new AbortController();
    controller.abort(new Error('PIN=secret'));
    const error = await rejection(open(ENDPOINT, controller.signal).send(BODY));
    expect(error.code).toBe('fints_aborted');
    expect(error.message).not.toContain('secret');
    expect(dnsMock).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('aborts pending DNS and never uses a late successful result', async () => {
    let callback!: DnsCallback;
    dnsMock.mockImplementation((_host, _options, cb) => {
      callback = cb;
    });
    const controller = new AbortController();
    const pending = open(ENDPOINT, controller.signal).send(BODY);
    controller.abort('private abort reason');
    await expect(pending).rejects.toMatchObject({ code: 'fints_aborted' });
    callback(null, [{ address: PUBLIC_V4, family: 4 }]);
    await Promise.resolve();
    expect(requestMock).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([false, true])(
    'aborts and destroys an active request, response=%s',
    async (hasResponse) => {
      const controller = new AbortController();
      const pending = open(ENDPOINT, controller.signal).send(BODY);
      const exchange = await started();
      const response = hasResponse ? respond(exchange) : undefined;
      controller.abort({ code: 'fints_timeout', message: 'PIN=secret' });
      const error = await rejection(pending);
      expect(error.code).toBe('fints_aborted');
      expect(error.message).not.toContain('secret');
      expect(exchange.req.destroy).toHaveBeenCalledTimes(1);
      if (response) expect(response.destroy).toHaveBeenCalledTimes(1);
      const callback = jest.fn();
      exchange.options.lookup!('bank.example.com', {}, callback);
      expect(callback.mock.calls[0][0]).toMatchObject({
        code: 'fints_aborted',
      });
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('close cancels every in-flight send and permanently prevents new I/O', async () => {
    const transport = open();
    const first = rejection(transport.send(BODY));
    const second = rejection(transport.send(BODY));
    await started();
    expect(exchanges).toHaveLength(2);
    transport.close();
    transport.close();
    expect((await first).code).toBe('fints_aborted');
    expect((await second).code).toBe('fints_aborted');
    for (const exchange of exchanges)
      expect(exchange.req.destroy).toHaveBeenCalledTimes(1);
    await expect(transport.send(BODY)).rejects.toMatchObject({
      code: 'fints_transport_closed',
    });
    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(dnsMock).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('close also cancels unresolved DNS', async () => {
    dnsMock.mockImplementation(() => undefined);
    const transport = open();
    const pending = transport.send(BODY);
    transport.close();
    await expect(pending).rejects.toMatchObject({ code: 'fints_aborted' });
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('destroys late responses and absorbs late errors after cancellation', async () => {
    const transport = open();
    const pending = transport.send(BODY);
    const exchange = await started();
    transport.close();
    await expect(pending).rejects.toMatchObject({ code: 'fints_aborted' });
    const response = respond(exchange);
    expect(response.destroy).toHaveBeenCalledTimes(1);
    expect(() => {
      response.emit('error', new Error('secret'));
      exchange.req.emit('error', new Error('secret'));
    }).not.toThrow();
  });

  it('does not replace global fetch or console methods', async () => {
    const fetch = globalThis.fetch;
    const log = console.log;
    const warn = console.warn;
    const error = console.error;
    const pending = open().send(BODY);
    succeed(await started());
    await pending;
    expect(globalThis.fetch).toBe(fetch);
    expect(console.log).toBe(log);
    expect(console.warn).toBe(warn);
    expect(console.error).toBe(error);
  });
});
