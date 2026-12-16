import { GLYPH_HEIGHT, GLYPH_WIDTH } from '../../shared/types.ts';
import type { BinaryImage } from './threshold.ts';

/**
 * Normalize a binary glyph bitmap to a fixed 16x24 binary grid.
 * Preserves aspect ratio by scaling to fit inside 16x24 and centering,
 * so narrow glyphs ('1', ':') remain distinguishable from wide digits ('0', '8').
 */
export function normalizeGlyph(
  src: BinaryImage,
  outW = GLYPH_WIDTH,
  outH = GLYPH_HEIGHT,
): Uint8Array {
  const out = new Uint8Array(outW * outH);
  if (src.width <= 0 || src.height <= 0) return out;

  const scale = Math.min(outW / src.width, outH / src.height);
  const drawW = Math.max(1, Math.min(outW, Math.round(src.width * scale)));
  const drawH = Math.max(1, Math.min(outH, Math.round(src.height * scale)));
  const offsetX = Math.floor((outW - drawW) / 2);
  const offsetY = Math.floor((outH - drawH) / 2);

  for (let y = 0; y < drawH; y++) {
    const sy = Math.min(src.height - 1, Math.floor(((y + 0.5) * src.height) / drawH));
    for (let x = 0; x < drawW; x++) {
      const sx = Math.min(src.width - 1, Math.floor(((x + 0.5) * src.width) / drawW));
      out[(offsetY + y) * outW + (offsetX + x)] = src.data[sy * src.width + sx];
    }
  }

  return out;
}

export function bitsToUint8Array(bits: string, expectedLen = GLYPH_WIDTH * GLYPH_HEIGHT): Uint8Array {
  const arr = new Uint8Array(expectedLen);
  const n = Math.min(expectedLen, bits.length);
  for (let i = 0; i < n; i++) {
    arr[i] = bits.charCodeAt(i) === 49 ? 1 : 0; // '1'
  }
  return arr;
}

export function uint8ArrayToBits(arr: Uint8Array): string {
  let out = '';
  for (let i = 0; i < arr.length; i++) {
    out += arr[i] ? '1' : '0';
  }
  return out;
}
