import { lookup, type LookupAddress } from 'node:dns';
import { type ClientRequest, type IncomingMessage } from 'node:http';
import { request, type RequestOptions } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { checkServerIdentity } from 'node:tls';

const DEADLINE_MS = 30_000;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 12 * 1024 * 1024;

const messages = {
  fints_invalid_endpoint: 'Die Bankadresse ist ungültig.',
  fints_endpoint_forbidden:
    'Die Bankadresse ist kein erlaubtes öffentliches Ziel.',
  fints_dns_failed: 'Die Bankadresse konnte nicht aufgelöst werden.',
  fints_transport_failed: 'Die sichere Bankverbindung ist fehlgeschlagen.',
  fints_redirect_rejected:
    'Eine Weiterleitung der Bankverbindung ist nicht erlaubt.',
  fints_http_error: 'Die Bank hat keine erfolgreiche HTTP-Antwort geliefert.',
  fints_request_too_large: 'Die Bankanfrage ist zu groß.',
  fints_response_too_large: 'Die Bankantwort ist zu groß.',
  fints_timeout: 'Die Zeit für die Bankverbindung ist abgelaufen.',
  fints_aborted: 'Die Bankverbindung wurde abgebrochen.',
  fints_transport_closed: 'Die Bankverbindung ist bereits geschlossen.',
} as const;
type ErrorCode = keyof typeof messages;

// Never attach a URL, raw error/cause, HTTP body or abort reason to these errors.
class TransportError extends Error {
  constructor(readonly code: ErrorCode) {
    super(messages[code]);
    this.name = 'FintsTransportError';
  }
}

// Deny special-purpose space, including the globally reachable special services.
// https://www.iana.org/assignments/iana-ipv4-special-registry/
const blockedV4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedV4.addSubnet(address, prefix, 'ipv4');
}
// Azure's virtual platform address is not a public bank, despite its public CIDR.
blockedV4.addAddress('168.63.129.16', 'ipv4');

// Allow only IANA-allocated global unicast, not the entire 2000::/3. Its gaps
// remain reserved. New allocations need review before being accepted here.
// https://www.iana.org/assignments/ipv6-unicast-address-assignments/
// This also excludes mapped/compatible IPv4, NAT64, local/scoped and multicast.
const globalV6 = new BlockList();
for (const [address, prefix] of [
  ['2001:200::', 23],
  ['2001:400::', 23],
  ['2001:600::', 23],
  ['2001:800::', 22],
  ['2001:c00::', 23],
  ['2001:e00::', 23],
  ['2001:1200::', 23],
  ['2001:1400::', 22],
  ['2001:1800::', 23],
  ['2001:1a00::', 23],
  ['2001:1c00::', 22],
  ['2001:2000::', 19],
  ['2001:4000::', 23],
  ['2001:4200::', 23],
  ['2001:4400::', 23],
  ['2001:4600::', 23],
  ['2001:4800::', 23],
  ['2001:4a00::', 23],
  ['2001:4c00::', 23],
  ['2001:5000::', 20],
  ['2001:8000::', 19],
  ['2001:a000::', 20],
  ['2001:b000::', 20],
  ['2003::', 18],
  ['2400::', 12],
  ['2410::', 12],
  ['2600::', 12],
  ['2610::', 23],
  ['2620::', 23],
  ['2630::', 12],
  ['2800::', 12],
  ['2a00::', 12],
  ['2a10::', 12],
  ['2c00::', 12],
] as const) {
  globalV6.addSubnet(address, prefix, 'ipv6');
}
// https://www.iana.org/assignments/iana-ipv6-special-registry/
const blockedV6 = new BlockList();
for (const [address, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['2620:4f:8000::', 48],
  ['3fff::', 20],
] as const) {
  blockedV6.addSubnet(address, prefix, 'ipv6');
}

function isPublicAddress(address: string): boolean {
  if (address.includes('%')) return false;
  const family = isIP(address);
  if (family === 4) return !blockedV4.check(address, 'ipv4');
  return (
    family === 6 &&
    globalV6.check(address, 'ipv6') &&
    !blockedV6.check(address, 'ipv6')
  );
}

function parseEndpoint(input: string): { url: URL; hostname: string } {
  if (
    typeof input !== 'string' ||
    !/^https:\/\//i.test(input) ||
    input.includes('#') ||
    input.includes('\\') ||
    Array.from(input).some(
      (char) => char.charCodeAt(0) <= 32 || char === '\x7f',
    )
  ) {
    throw new TransportError('fints_invalid_endpoint');
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new TransportError('fints_invalid_endpoint');
  }
  const authority = input.slice(input.indexOf('//') + 2).split(/[/?]/, 1)[0];
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username ||
    url.password ||
    authority.includes('@') ||
    (url.port !== '' && url.port !== '443')
  ) {
    throw new TransportError('fints_invalid_endpoint');
  }
  // WHATWG URL canonicalizes non-decimal IPv4 and compresses IPv6 first.
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hostname)) {
    if (!isPublicAddress(hostname)) {
      throw new TransportError('fints_endpoint_forbidden');
    }
  } else {
    const domain = hostname.toLowerCase().replace(/\.$/, '');
    const labels = domain.split('.');
    if (
      domain.length > 253 ||
      labels.length < 2 ||
      labels.some(
        (label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
      ) ||
      /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|arpa|invalid|test|example|onion|alt)$/.test(
        domain,
      )
    ) {
      throw new TransportError('fints_endpoint_forbidden');
    }
  }
  return { url, hostname };
}

function abortError(signal: AbortSignal): TransportError {
  return signal.reason instanceof TransportError
    ? signal.reason
    : new TransportError('fints_aborted');
}

async function withDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  // Do not propagate caller-controlled AbortSignal.reason, which can contain PINs.
  if (signal?.aborted) throw new TransportError('fints_aborted');
  const controller = new AbortController();
  const abort = () => controller.abort(new TransportError('fints_aborted'));
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(
    () => controller.abort(new TransportError('fints_timeout')),
    DEADLINE_MS,
  );
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function resolvePublicAddress(
  hostname: string,
  signal: AbortSignal,
): Promise<LookupAddress> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  const family = isIP(hostname);
  if (family) {
    return isPublicAddress(hostname)
      ? Promise.resolve({ address: hostname, family })
      : Promise.reject(new TransportError('fints_endpoint_forbidden'));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: TransportError, address?: LookupAddress) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(address!);
    };
    const abort = () => finish(abortError(signal));
    signal.addEventListener('abort', abort, { once: true });
    try {
      // Absolute name prevents OS DNS search suffixes. Never cache across sends.
      lookup(
        `${hostname.replace(/\.$/, '')}.`,
        { all: true, verbatim: true },
        (error, addresses) => {
          // getaddrinfo cannot be cancelled. Ignore its result after cancellation.
          if (settled) return;
          if (error || addresses.length === 0) {
            finish(new TransportError('fints_dns_failed'));
          } else if (
            addresses.some(
              (address) =>
                isIP(address.address) !== address.family ||
                !isPublicAddress(address.address),
            )
          ) {
            // Reject mixed public/private answers, not just the first address.
            finish(new TransportError('fints_endpoint_forbidden'));
          } else {
            finish(undefined, { ...addresses[0] });
          }
        },
      );
    } catch {
      finish(new TransportError('fints_dns_failed'));
    }
  });
}

/** Validate without HTTP/bank contact. DNS validation is repeated on every send. */
export async function validateBankEndpoint(input: string): Promise<string> {
  return withDeadline(async (signal) => {
    const { url, hostname } = parseEndpoint(input);
    await resolvePublicAddress(hostname, signal);
    return url.toString();
  });
}

function sendRequest(
  url: URL,
  hostname: string,
  address: LookupAddress,
  body: Buffer,
  signal: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let req: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    let settled = false;
    let bytes = 0;
    const chunks: Buffer[] = [];
    const finish = (error?: TransportError, result?: Buffer) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      chunks.length = 0;
      if (error) reject(error);
      else resolve(result!);
      // No pooled sockets or background body draining, even on redirects/errors.
      response?.destroy();
      req?.destroy();
    };
    const abort = () => finish(abortError(signal));
    const failed = () => finish(new TransportError('fints_transport_failed'));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });

    // The TLS socket receives only this verified address. It cannot perform a
    // second, unvalidated DNS lookup or select a different Happy Eyeballs target.
    const pinnedLookup: LookupFunction = (host, options, callback) => {
      if (signal.aborted || settled) {
        callback(abortError(signal), '', address.family);
      } else if (host !== hostname) {
        callback(
          new TransportError('fints_endpoint_forbidden'),
          '',
          address.family,
        );
      } else if (options.all) {
        callback(null, [{ ...address }]);
      } else {
        callback(null, address.address, address.family);
      }
    };
    const options: RequestOptions & { autoSelectFamily: boolean } = {
      protocol: 'https:',
      hostname,
      port: 443,
      path: `${url.pathname}${url.search}`,
      method: 'POST',
      agent: false,
      family: address.family,
      autoSelectFamily: false,
      lookup: pinnedLookup,
      servername: isIP(hostname) ? '' : hostname.replace(/\.$/, ''),
      rejectUnauthorized: true,
      checkServerIdentity,
      minVersion: 'TLSv1.2',
      maxHeaderSize: 16 * 1024,
      insecureHTTPParser: false,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': body.length,
        'Accept-Encoding': 'identity',
        Connection: 'close',
      },
    };
    try {
      req = request(options, (res) => {
        res.on('error', failed);
        if (settled) {
          res.destroy();
          return;
        }
        response = res;
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          finish(new TransportError('fints_redirect_rejected'));
          return;
        }
        if (status < 200 || status >= 300) {
          finish(new TransportError('fints_http_error'));
          return;
        }
        const length = res.headers['content-length'];
        if (length !== undefined) {
          if (!/^\d+$/.test(length)) {
            finish(new TransportError('fints_http_error'));
            return;
          }
          if (Number(length) > MAX_RESPONSE_BYTES) {
            finish(new TransportError('fints_response_too_large'));
            return;
          }
        }
        res.on('data', (chunk: Buffer) => {
          if (settled) return;
          bytes += chunk.length;
          if (bytes > MAX_RESPONSE_BYTES) {
            finish(new TransportError('fints_response_too_large'));
          } else {
            chunks.push(chunk);
          }
        });
        res.once('aborted', failed);
        res.once('close', () => {
          if (!settled) failed();
        });
        res.once('end', () => {
          if (settled) return;
          if (!res.complete) failed();
          else finish(undefined, Buffer.concat(chunks, bytes));
        });
      });
      req.on('error', failed);
      req.once('close', () => {
        if (!settled) failed();
      });
      // A synchronous request hook may cancel while request() is constructing.
      if (settled || signal.aborted) {
        abort();
        req.destroy();
      } else {
        req.end(body);
      }
    } catch {
      failed();
    }
  });
}

/** Each send opens a fresh, verified TLS connection to the confirmed endpoint. */
export function createSecureTransport(
  endpoint: string,
  signal?: AbortSignal,
): { send(body: Buffer): Promise<Buffer>; close(): void } {
  const { url, hostname } = parseEndpoint(endpoint);
  const lifetime = new AbortController();
  const combined = signal
    ? AbortSignal.any([signal, lifetime.signal])
    : lifetime.signal;
  return {
    async send(body: Buffer): Promise<Buffer> {
      if (lifetime.signal.aborted) {
        throw new TransportError('fints_transport_closed');
      }
      if (!Buffer.isBuffer(body)) {
        throw new TransportError('fints_transport_failed');
      }
      if (body.length > MAX_REQUEST_BYTES) {
        throw new TransportError('fints_request_too_large');
      }
      return withDeadline(async (deadline) => {
        const address = await resolvePublicAddress(hostname, deadline);
        return sendRequest(url, hostname, address, body, deadline);
      }, combined);
    },
    close(): void {
      lifetime.abort();
    },
  };
}
