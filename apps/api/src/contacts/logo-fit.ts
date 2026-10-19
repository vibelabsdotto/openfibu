import {
  BadRequestException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { INVOICE_LOGO_MAX_BYTES } from '../invoices/invoice-logo';
import {
  LOGO_MAX_EDGE,
  LOGO_MAX_PIXELS,
  scalePng,
  type ScaleResult,
} from './logo-scale';

/** Decoding needs width * height * 4 bytes, plus about the same again for
 * the inflated scanlines. 12 MP keeps one decode near 150 MB. */
const DECODE_MAX_EDGE = 12_000;
const DECODE_MAX_PIXELS = 12_000_000;
/** A scaling run that takes longer than this is stopped. */
const SCALE_TIMEOUT_MS = 30_000;
/** Upload limit for the route. PNGs above 2 MB may still fit after scaling;
 * everything else above INVOICE_LOGO_MAX_BYTES is rejected by the store. */
export const LOGO_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

type Fitted = { bytes: Buffer; mime: string };

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const fits = (width: number, height: number) =>
  width > 0 &&
  height > 0 &&
  width <= LOGO_MAX_EDGE &&
  height <= LOGO_MAX_EDGE &&
  width * height <= LOGO_MAX_PIXELS;
const invalidImage = () =>
  new BadRequestException({ error: 'logo_invalid_image' });

/** PNG: scale down when the image is larger than the invoice logo limits,
 * or when its file is above 2 MB. JPEG: no decoder is available, so an
 * oversized JPEG is rejected with its own code. Other bytes pass through
 * unchanged; storeInvoiceLogo validates and rejects them.
 *
 * Scaling runs in a worker thread, one at a time per process. Another upload
 * that needs scaling meanwhile gets 429 logo_resize_busy. Uploads that fit
 * already never wait. */
export async function fitInvoiceLogo(
  bytes: Buffer,
  mime: string,
): Promise<Fitted> {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(pngSignature)) {
    if (bytes.toString('latin1', 12, 16) !== 'IHDR') throw invalidImage();
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (fits(width, height) && bytes.length <= INVOICE_LOGO_MAX_BYTES)
      return { bytes, mime };
    if (
      !width ||
      !height ||
      width > DECODE_MAX_EDGE ||
      height > DECODE_MAX_EDGE ||
      width * height > DECODE_MAX_PIXELS
    )
      throw new BadRequestException({
        error: 'logo_dimensions_too_large',
        message:
          'Das Bild ist zu groß. Bitte höchstens 12 Megapixel und 12000 Pixel Kantenlänge hochladen.',
      });
    const result = await scaleExclusive(bytes, width, height);
    if (result.kind === 'invalid') throw invalidImage();
    // Still above 2 MB: the store answers 413 logo_too_large.
    if (result.kind === 'too_large') return { bytes, mime };
    return { bytes: result.bytes, mime: 'image/png' };
  }
  if (bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8) {
    const size = jpegSize(bytes);
    if (size && !fits(size.width, size.height))
      throw new BadRequestException({
        error: 'logo_jpeg_too_large',
        message:
          'JPEG-Logos gehen bis 2048 Pixel Kantenlänge. Bitte verkleinern oder als PNG hochladen.',
      });
  }
  return { bytes, mime };
}

let scaling = false;

async function scaleExclusive(
  bytes: Buffer,
  width: number,
  height: number,
): Promise<ScaleResult> {
  if (scaling)
    throw new HttpException(
      {
        error: 'logo_resize_busy',
        message:
          'Gerade wird ein anderes Logo verkleinert. Bitte in ein paar Sekunden noch einmal hochladen.',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  scaling = true;
  try {
    return await scaleInWorker(bytes, width, height);
  } finally {
    scaling = false;
  }
}

/** Compiled builds (nest build, start:dev) ship logo-fit.worker.js next to
 * this file. Run from TypeScript sources (jest, tsx) there is no worker file;
 * then the same function runs inline. */
const workerFile = join(__dirname, 'logo-fit.worker.js');

function scaleInWorker(
  bytes: Buffer,
  width: number,
  height: number,
): Promise<ScaleResult> {
  const input = { bytes, width, height, maxBytes: INVOICE_LOGO_MAX_BYTES };
  if (!existsSync(workerFile))
    return Promise.resolve(scalePng(bytes, width, height, input.maxBytes));
  const failed = () =>
    new ServiceUnavailableException({
      error: 'logo_resize_failed',
      message:
        'Das Logo konnte nicht verkleinert werden. Bitte ein kleineres Bild hochladen.',
    });
  return new Promise<ScaleResult>((resolve, reject) => {
    // One thread per upload: its exit frees the decoded pixels.
    const worker = new Worker(workerFile, { workerData: input });
    let settled = false;
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      outcome();
      void worker.terminate();
    };
    const timer = setTimeout(
      () => finish(() => reject(failed())),
      SCALE_TIMEOUT_MS,
    );
    worker.once('message', (message: ScaleResult) =>
      finish(() =>
        resolve(
          message.kind === 'scaled'
            ? { kind: 'scaled', bytes: Buffer.from(message.bytes) }
            : message,
        ),
      ),
    );
    worker.once('error', () => finish(() => reject(failed())));
    worker.once('exit', () => finish(() => reject(failed())));
  });
}

/** Frame size from the first SOF0/1/2 marker; undefined when not found. */
function jpegSize(
  bytes: Buffer,
): { width: number; height: number } | undefined {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return undefined;
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset++;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    if ([0xc0, 0xc1, 0xc2].includes(marker))
      return {
        height: bytes.readUInt16BE(offset + 5),
        width: bytes.readUInt16BE(offset + 7),
      };
    if (marker === 0xda || length < 2) return undefined;
    offset += 2 + length;
  }
  return undefined;
}
