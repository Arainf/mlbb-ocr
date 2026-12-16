import type { ColorThreshold, RgbaImage } from '../../shared/types.ts';

export interface BinaryImage {
  width: number;
  height: number;
  /** Row-major 0 (background) or 1 (foreground). */
  data: Uint8Array;
}

/**
 * Threshold an RGBA crop on target digit colour + minimum luminance.
 * Foreground pixels (1) are within maxDist Euclidean RGB distance of (r, g, b)
 * and at least minLuma brightness.
 */
export function thresholdCrop(img: RgbaImage, cfg: ColorThreshold): BinaryImage {
  const { width, height, data } = img;
  const out = new Uint8Array(width * height);
  const tr = cfg.r;
  const tg = cfg.g;
  const tb = cfg.b;
  const maxDistSq = cfg.maxDist * cfg.maxDist;
  const minLuma = cfg.minLuma;

  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luma < minLuma) continue;
    const dr = r - tr;
    const dg = g - tg;
    const db = b - tb;
    if (dr * dr + dg * dg + db * db <= maxDistSq) {
      out[i] = 1;
    }
  }

  return { width, height, data: out };
}
