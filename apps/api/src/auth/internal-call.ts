import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type RequestListener,
} from 'node:http';
import { duplexPair, type Duplex } from 'node:stream';
import type { AuthContext } from './auth.types';

/**
 * Identity of a call the API makes to its own routes on behalf of a caller it
 * has already authenticated (/mcp). It belongs to a connection that exists only
 * in this process: no request from outside can carry it. Role and scopes are
 * still checked by the guard on every call.
 */
const callers = new WeakMap<object, AuthContext>();

export function internalCaller(request: {
  socket?: object;
}): AuthContext | undefined {
  return request.socket && callers.get(request.socket);
}

export interface InternalAnswer {
  status: number;
  headers: IncomingHttpHeaders;
  bytes: Buffer;
}

/** One HTTP request to our own app over a pair of streams, without a port. */
export function callInternally(
  app: RequestListener,
  caller: { auth: AuthContext; ip: string },
  call: { method: string; url: string; type?: string; bytes?: Buffer },
): Promise<InternalAnswer> {
  const [client, remote] = duplexPair();
  Object.assign(remote, { remoteAddress: caller.ip });
  callers.set(remote, caller.auth);
  // Never listens: `connection` is the documented way to hand it a stream.
  createServer(app).emit('connection', remote);
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: 'localhost',
        method: call.method,
        path: call.url,
        createConnection: (): Duplex => client,
        headers: call.bytes
          ? { 'content-type': call.type, 'content-length': call.bytes.length }
          : {},
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 500,
            headers: response.headers,
            bytes: Buffer.concat(chunks),
          }),
        );
      },
    );
    outgoing.on('error', reject);
    outgoing.end(call.bytes);
  });
}
