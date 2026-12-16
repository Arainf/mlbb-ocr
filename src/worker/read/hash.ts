import type { BinaryImage } from './threshold.ts';

/**
 * Fast FNV-1a 32-bit hash of a thresholded binary crop.
 * Used to skip redundant glyph matching when the crop is unchanged between frames.
 */
export function hashBinaryImage(bin: BinaryImage): number {
  let h = 0x811c9dc5;
  h ^= bin.width & 0xff;
  h = Math.imul(h, 0x01000193);
  h ^= bin.height & 0xff;
  h = Math.imul(h, 0x01000193);

  const data = bin.data;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
