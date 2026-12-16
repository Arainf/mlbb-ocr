import { compareAnchor } from './anchor.ts';
import type {
  AnchorLockState,
  AnchorReference,
  AnchorTransform,
  CropRect,
  PixelRect,
  RgbaImage,
} from './types.ts';

export const IDENTITY_TRANSFORM: AnchorTransform = {
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  similarity: 1,
};

export const DEFAULT_SEARCH_SCALES = [0.85, 0.92, 1.0, 1.08, 1.15] as const;

/**
 * Apply a locked anchor scale & offset transform to any fractional crop rectangle,
 * scaling around the anchor's top-left origin and shifting by (offsetX, offsetY).
 */
export function applyAnchorTransform(
  rect: CropRect,
  anchor: CropRect,
  transform: AnchorTransform,
): CropRect {
  const x = anchor.x + (rect.x - anchor.x) * transform.scale + transform.offsetX;
  const y = anchor.y + (rect.y - anchor.y) * transform.scale + transform.offsetY;
  const w = rect.w * transform.scale;
  const h = rect.h * transform.scale;

  const cx = Math.max(0, Math.min(0.999, x));
  const cy = Math.max(0, Math.min(0.999, y));
  return {
    x: cx,
    y: cy,
    w: Math.max(0.001, Math.min(1 - cx, w)),
    h: Math.max(0.001, Math.min(1 - cy, h)),
  };
}

/**
 * Compute a compact pixel search ROI around the expected anchor position
 * (never scanning the full frame).
 */
export function getAnchorSearchRoi(
  anchorPx: PixelRect,
  frameW: number,
  frameH: number,
  padFactor = 1.25,
): PixelRect {
  const padX = Math.round(anchorPx.w * padFactor);
  const padY = Math.round(anchorPx.h * padFactor);
  const x = Math.max(0, anchorPx.x - padX);
  const y = Math.max(0, anchorPx.y - padY);
  const x2 = Math.min(frameW, anchorPx.x + anchorPx.w + padX);
  const y2 = Math.min(frameH, anchorPx.y + anchorPx.h + padY);
  return {
    x,
    y,
    w: Math.max(1, x2 - x),
    h: Math.max(1, y2 - y),
  };
}

function sliceSubImage(img: RgbaImage, x: number, y: number, w: number, h: number): RgbaImage {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) {
    const src = ((y + row) * img.width + x) * 4;
    out.set(img.data.subarray(src, src + w * 4), row * w * 4);
  }
  return { width: w, height: h, data: out };
}

/**
 * Locate the HUD anchor within a compact search ROI across multiple scales.
 * Returns the best matching transform if similarity >= ref.minSimilarity, else null.
 */
export function locateAnchorMultiScale(
  roiImg: RgbaImage,
  roiRectPx: PixelRect,
  baseAnchorPx: PixelRect,
  ref: AnchorReference,
  frameW: number,
  frameH: number,
  scales: readonly number[] = DEFAULT_SEARCH_SCALES,
): AnchorTransform | null {
  let best: AnchorTransform | null = null;
  let bestSim = -1;

  for (const scale of scales) {
    const w = Math.max(4, Math.round(baseAnchorPx.w * scale));
    const h = Math.max(4, Math.round(baseAnchorPx.h * scale));
    if (w > roiImg.width || h > roiImg.height) continue;

    // Coarse step first (2-4 px) then refine around best candidate at 1 px
    const step = Math.max(2, Math.floor(Math.min(w, h) / 6));
    let coarseX = 0;
    let coarseY = 0;
    let coarseSim = -1;

    for (let y = 0; y <= roiImg.height - h; y += step) {
      for (let x = 0; x <= roiImg.width - w; x += step) {
        const sub = sliceSubImage(roiImg, x, y, w, h);
        const { similarity } = compareAnchor(sub, ref);
        if (similarity > coarseSim) {
          coarseSim = similarity;
          coarseX = x;
          coarseY = y;
        }
      }
    }

    // Fine 1-pixel refinement around coarse peak
    const minY = Math.max(0, coarseY - step);
    const maxY = Math.min(roiImg.height - h, coarseY + step);
    const minX = Math.max(0, coarseX - step);
    const maxX = Math.min(roiImg.width - w, coarseX + step);

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const sub = sliceSubImage(roiImg, x, y, w, h);
        const { similarity } = compareAnchor(sub, ref);
        if (similarity > bestSim) {
          bestSim = similarity;
          const absX = roiRectPx.x + x;
          const absY = roiRectPx.y + y;
          best = {
            scale,
            offsetX: (absX - baseAnchorPx.x) / frameW,
            offsetY: (absY - baseAnchorPx.y) / frameH,
            similarity,
          };
        }
      }
    }
  }

  if (!best || best.similarity < ref.minSimilarity) {
    return null;
  }
  return best;
}

/**
 * Manages session-start multi-scale anchor lock and periodic drift rechecking.
 * If the anchor moves during a periodic recheck, pauses all fields and recalibrates.
 */
export class AnchorLockManager {
  private state: AnchorLockState = 'disabled';
  private transform: AnchorTransform = { ...IDENTITY_TRANSFORM };
  private lastRecheckAt = 0;
  private consecutiveMisses = 0;
  private readonly recheckIntervalMs: number;
  private readonly driftMissThreshold: number;

  constructor(recheckIntervalMs = 3000, driftMissThreshold = 2) {
    this.recheckIntervalMs = recheckIntervalMs;
    this.driftMissThreshold = driftMissThreshold;
  }

  get lockState(): AnchorLockState {
    return this.state;
  }

  get currentTransform(): AnchorTransform {
    return { ...this.transform };
  }

  reset(hasAnchorRef: boolean): void {
    this.state = hasAnchorRef ? 'searching' : 'disabled';
    this.transform = { ...IDENTITY_TRANSFORM };
    this.lastRecheckAt = 0;
    this.consecutiveMisses = 0;
  }

  /** Whether the caller should supply the broader anchor search ROI on this frame. */
  needsSearchRoi(): boolean {
    return this.state === 'searching' || this.state === 'recalibrating';
  }

  /**
   * Attempt to lock (or re-lock) using the broader anchor search ROI.
   * Returns true if locked on this frame.
   */
  tryLock(
    roiImg: RgbaImage,
    roiRectPx: PixelRect,
    baseAnchorPx: PixelRect,
    ref: AnchorReference,
    frameW: number,
    frameH: number,
    tMs: number,
  ): boolean {
    const found = locateAnchorMultiScale(roiImg, roiRectPx, baseAnchorPx, ref, frameW, frameH);
    if (found) {
      this.transform = found;
      this.state = 'locked';
      this.lastRecheckAt = tMs;
      this.consecutiveMisses = 0;
      return true;
    }
    return false;
  }

  /**
   * Periodic drift recheck while locked (every `recheckIntervalMs`, default 3 s).
   * If anchor no longer matches at the locked position for `driftMissThreshold` checks,
   * transitions to 'recalibrating' so all fields pause until re-locked.
   */
  recheckLocked(anchorImg: RgbaImage, ref: AnchorReference, tMs: number): {
    hudVisible: boolean;
    similarity: number;
    recalibrating: boolean;
  } {
    const check = compareAnchor(anchorImg, ref);
    if (check.visible) {
      this.consecutiveMisses = 0;
      if (tMs - this.lastRecheckAt >= this.recheckIntervalMs) {
        this.lastRecheckAt = tMs;
      }
      return { hudVisible: true, similarity: check.similarity, recalibrating: false };
    }

    // Anchor not visible at locked position: check if it's time for a drift recheck
    if (tMs - this.lastRecheckAt >= this.recheckIntervalMs) {
      this.lastRecheckAt = tMs;
      this.consecutiveMisses += 1;
      if (this.consecutiveMisses >= this.driftMissThreshold) {
        this.state = 'recalibrating';
      }
    }
    return {
      hudVisible: false,
      similarity: check.similarity,
      recalibrating: this.state === 'recalibrating',
    };
  }
}
