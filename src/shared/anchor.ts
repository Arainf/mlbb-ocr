import type { AnchorReference, RgbaImage } from './types.ts';

const ANCHOR_MAX_DIM = 32;

/**
 * Downsample an RGBA anchor crop to a compact grayscale vector (<= 32x32)
 * for fast comparison against a saved reference.
 */
export function extractAnchorGray(img: RgbaImage, targetW?: number, targetH?: number): {
  width: number;
  height: number;
  gray: number[];
} {
  const outW = targetW ?? Math.min(ANCHOR_MAX_DIM, Math.max(1, img.width));
  const outH = targetH ?? Math.min(ANCHOR_MAX_DIM, Math.max(1, img.height));
  const gray = new Array<number>(outW * outH);

  for (let y = 0; y < outH; y++) {
    const srcY = Math.min(img.height - 1, Math.floor(((y + 0.5) * img.height) / outH));
    for (let x = 0; x < outW; x++) {
      const srcX = Math.min(img.width - 1, Math.floor(((x + 0.5) * img.width) / outW));
      const idx = (srcY * img.width + srcX) * 4;
      const r = img.data[idx];
      const g = img.data[idx + 1];
      const b = img.data[idx + 2];
      gray[y * outW + x] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
  }

  return { width: outW, height: outH, gray };
}

export function createAnchorReference(img: RgbaImage, minSimilarity = 0.85): AnchorReference {
  const { width, height, gray } = extractAnchorGray(img);
  return { width, height, gray, minSimilarity };
}

/**
 * Compare a live anchor crop against a saved reference.
 * Combines mean absolute intensity agreement and normalized cross-correlation
 * so both flat overlays and shifted brightness changes are detected reliably.
 * Returns a similarity score in [0, 1].
 */
export function compareAnchor(img: RgbaImage, ref: AnchorReference): {
  visible: boolean;
  similarity: number;
} {
  const { gray } = extractAnchorGray(img, ref.width, ref.height);
  const n = ref.gray.length;
  if (n === 0 || gray.length !== n) {
    return { visible: false, similarity: 0 };
  }

  let sumAbsDiff = 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    sumAbsDiff += Math.abs(gray[i] - ref.gray[i]);
    meanA += gray[i];
    meanB += ref.gray[i];
  }
  meanA /= n;
  meanB /= n;

  const madScore = 1 - sumAbsDiff / (n * 255);

  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const da = gray[i] - meanA;
    const db = ref.gray[i] - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }

  // If the reference has variance, combine NCC with MAD; if flat, rely on MAD.
  let similarity: number;
  if (varA > 1e-3 && varB > 1e-3) {
    const ncc = Math.max(0, cov / Math.sqrt(varA * varB));
    similarity = 0.5 * madScore + 0.5 * ncc;
  } else {
    similarity = madScore;
  }

  return {
    visible: similarity >= ref.minSimilarity,
    similarity,
  };
}
