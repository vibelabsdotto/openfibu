import { parentPort, workerData } from 'node:worker_threads';
import { scalePng } from './logo-scale';

/** One logo per worker: logo-fit.ts starts it, reads one message, and the
 * thread exits, which frees the decoded pixels. */
const input = workerData as {
  bytes: Uint8Array;
  width: number;
  height: number;
  maxBytes: number;
};
const result = scalePng(
  Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.length),
  input.width,
  input.height,
  input.maxBytes,
);
parentPort?.postMessage(result);
