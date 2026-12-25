import type { RequestHandler, Response } from 'express';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { CachedBody } from './read-cache';

const encoders: Record<string, (body: Buffer) => Promise<Buffer>> = {
  br: (body) =>
    promisify(brotliCompress)(body, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 4 },
    }),
  gzip: (body) => promisify(gzip)(body),
};
const TEXT = /^(?:application\/(?:json|xml)|text\/)/;
const MIN_BYTES = 1024;

/** Compresses finished JSON and text answers. Streams and files that carry
 * their own compression (PDF, images, ZIP) go out as they are. */
export const compressResponses: RequestHandler = (request, response, next) => {
  const end = response.end.bind(response) as (...args: unknown[]) => Response;
  response.end = ((...args: unknown[]) => {
    const [chunk, encoding] = args;
    const type = response.getHeader('Content-Type');
    if (
      response.headersSent ||
      typeof type !== 'string' ||
      !TEXT.test(type) ||
      response.getHeader('Content-Encoding') ||
      !(typeof chunk === 'string' || Buffer.isBuffer(chunk))
    )
      return end(...args);
    response.vary('Accept-Encoding');
    const accepted = request.acceptsEncodings(['br', 'gzip']);
    const body = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(
          chunk,
          typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8',
        );
    if (!accepted || body.length < MIN_BYTES) return end(...args);
    const known = (response.locals as { cachedBody?: CachedBody }).cachedBody
      ?.encoded;
    let encoded = known?.get(accepted);
    if (!encoded) {
      encoded = encoders[accepted](body);
      known?.set(accepted, encoded);
    }
    encoded.then(
      (small) => {
        response.setHeader('Content-Encoding', accepted);
        response.setHeader('Content-Length', small.length);
        end(small);
      },
      () => end(body),
    );
    return response;
  }) as Response['end'];
  next();
};
