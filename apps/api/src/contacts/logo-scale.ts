import { PNG } from 'pngjs';

/** Same limits as bounds() in invoices/invoice-logo.ts, which stays the
 * authoritative check. Scaling only brings oversized PNGs inside them. */
export const LOGO_MAX_EDGE = 2048;
export const LOGO_MAX_PIXELS = 4_000_000;

export type ScaleResult =
  | { kind: 'scaled'; bytes: Buffer }
  | { kind: 'too_large' }
  | { kind: 'invalid' };

/** Decodes, scales and re-encodes a PNG. CPU-heavy: runs in the logo worker
 * (logo-fit.worker.ts). The caller has checked the IHDR size limits, so the
 * decoded image is bounded. Imports nothing but pngjs, so the worker starts
 * without the Nest module graph. */
export function scalePng(
  bytes: Buffer,
  width: number,
  height: number,
  maxBytes: number,
): ScaleResult {
  let current = decodeScaled(bytes, width, height);
  if (!current) return { kind: 'invalid' };
  // Photo-like logos may need further passes to fit the 2 MB storage limit.
  // Each pass starts from the previous, already smaller image.
  for (let pass = 0; pass < 5; pass++) {
    const encoded = PNG.sync.write(current as PNG, {
      colorType: 6,
      inputColorType: 6,
      inputHasAlpha: true,
      bitDepth: 8,
    });
    if (encoded.length <= maxBytes) return { kind: 'scaled', bytes: encoded };
    current = resize(
      current,
      Math.max(1, Math.floor(current.width * 0.7)),
      Math.max(1, Math.floor(current.height * 0.7)),
    );
  }
  return { kind: 'too_large' };
}

export type Rgba = { width: number; height: number; data: Buffer };

/** Full-size pixels live only inside this call, so they can be freed before
 * the encoding passes start. */
function decodeScaled(
  bytes: Buffer,
  width: number,
  height: number,
): Rgba | undefined {
  let source: Rgba;
  try {
    source = PNG.sync.read(bytes, { checkCRC: true });
  } catch {
    return undefined;
  }
  if (source.width !== width || source.height !== height) return undefined;
  const scale = Math.min(
    1,
    LOGO_MAX_EDGE / width,
    LOGO_MAX_EDGE / height,
    Math.sqrt(LOGO_MAX_PIXELS / (width * height)),
  );
  return resize(
    source,
    Math.max(1, Math.floor(width * scale)),
    Math.max(1, Math.floor(height * scale)),
  );
}

/** Area-average downscale with premultiplied alpha (no dark fringes). */
export function resize(src: Rgba, w: number, h: number): Rgba {
  const { width: sw, height: sh, data } = src;
  const out = Buffer.alloc(w * h * 4);
  const fx = sw / w;
  const fy = sh / h;
  for (let ty = 0; ty < h; ty++) {
    const y0 = ty * fy;
    const y1 = y0 + fy;
    for (let tx = 0; tx < w; tx++) {
      const x0 = tx * fx;
      const x1 = x0 + fx;
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        area = 0;
      for (let sy = Math.floor(y0); sy < Math.min(sh, Math.ceil(y1)); sy++) {
        const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
        for (let sx = Math.floor(x0); sx < Math.min(sw, Math.ceil(x1)); sx++) {
          const weight = wy * (Math.min(sx + 1, x1) - Math.max(sx, x0));
          const i = (sy * sw + sx) * 4;
          const alpha = data[i + 3] * weight;
          r += data[i] * alpha;
          g += data[i + 1] * alpha;
          b += data[i + 2] * alpha;
          a += alpha;
          area += weight;
        }
      }
      const o = (ty * w + tx) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
      }
      out[o + 3] = area > 0 ? Math.round(a / area) : 0;
    }
  }
  return { width: w, height: h, data: out };
}
