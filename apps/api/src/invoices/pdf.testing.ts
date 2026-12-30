import { inflateSync } from 'node:zlib';

/** How many pieces of text a PDF prints in the highlight colour. */
export function highlightedPieces(pdf: Buffer): number {
  const streams = pdf
    .toString('latin1')
    .matchAll(/stream\n([\s\S]*?)\nendstream/g);
  let count = 0;
  for (const [, stream] of streams) {
    let commands: string;
    try {
      commands = inflateSync(Buffer.from(stream, 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    const red = /0\.70588\d* 0\.13725\d* 0\.09411\d* scn/g;
    count += commands.match(red)?.length ?? 0;
  }
  return count;
}
