import { describe, expect, it } from 'vitest';
import { createAnchorReference } from '../src/shared/anchor.ts';
import {
  AnchorLockManager,
  applyAnchorTransform,
  locateAnchorMultiScale,
} from '../src/shared/anchorLocator.ts';
import {
  createDefaultProfile,
  detectAspectLabel,
  groupProfilesByAspect,
  selectProfileForAspect,
} from '../src/shared/profile.ts';
import type { RgbaImage } from '../src/shared/types.ts';

function makeImage(
  w: number,
  h: number,
  fn: (x: number, y: number) => [number, number, number],
): RgbaImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const idx = (y * w + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

describe('Phase 8 multi-profile aspect grouping & multi-scale anchor lock', () => {
  it('detects aspect ratio labels and groups profiles by aspect', () => {
    expect(detectAspectLabel(1920, 1080)).toBe('16:9');
    expect(detectAspectLabel(2340, 1080)).toBe('19.5:9');
    expect(detectAspectLabel(1600, 1200)).toBe('4:3');

    const p1 = { ...createDefaultProfile(), name: 'emu-1080p', aspect: '16:9' };
    const p2 = { ...createDefaultProfile(), name: 'phone-wide', aspect: '19.5:9' };
    const grouped = groupProfilesByAspect([p1, p2]);
    expect(grouped.get('16:9')?.map((p) => p.name)).toEqual(['emu-1080p']);
    expect(grouped.get('19.5:9')?.map((p) => p.name)).toEqual(['phone-wide']);

    expect(selectProfileForAspect([p1, p2], 2340, 1080).name).toBe('phone-wide');
  });

  it('transforms crop rectangles using locked scale and offset', () => {
    const anchor = { x: 0.4, y: 0.02, w: 0.05, h: 0.03 };
    const field = { x: 0.5, y: 0.04, w: 0.04, h: 0.02 };

    const same = applyAnchorTransform(field, anchor, {
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      similarity: 1,
    });
    expect(same).toEqual(field);

    const shifted = applyAnchorTransform(field, anchor, {
      scale: 1.1,
      offsetX: 0.02,
      offsetY: -0.01,
      similarity: 0.95,
    });
    expect(shifted.x).toBeCloseTo(0.4 + 0.1 * 1.1 + 0.02, 5);
    expect(shifted.y).toBeCloseTo(0.02 + 0.02 * 1.1 - 0.01, 5);
    expect(shifted.w).toBeCloseTo(0.044, 5);
    expect(shifted.h).toBeCloseTo(0.022, 5);
  });

  it('locates a shifted anchor within a search ROI and locks/recalibrates on drift', () => {
    // Distinctive 20x12 anchor pattern
    const anchorPattern = makeImage(20, 12, (x, y) => {
      if (x >= 4 && x <= 15 && y >= 2 && y <= 9) {
        return x < 10 ? [240, 210, 90] : [60, 170, 250];
      }
      return [20, 24, 32];
    });
    const ref = createAnchorReference(anchorPattern, 0.85);

    // Place the anchor shifted by (+12, +6) inside a 60x36 search ROI
    const roi = makeImage(60, 36, (x, y) => {
      const lx = x - 12;
      const ly = y - 6;
      if (lx >= 0 && lx < 20 && ly >= 0 && ly < 12) {
        const idx = (ly * 20 + lx) * 4;
        return [anchorPattern.data[idx], anchorPattern.data[idx + 1], anchorPattern.data[idx + 2]];
      }
      return [15, 18, 25];
    });

    const found = locateAnchorMultiScale(
      roi,
      { x: 100, y: 20, w: 60, h: 36 },
      { x: 100, y: 20, w: 20, h: 12 },
      ref,
      1920,
      1080,
      [0.9, 1.0, 1.1],
    );
    expect(found).not.toBeNull();
    expect(found!.scale).toBe(1.0);
    expect(found!.offsetX).toBeCloseTo(12 / 1920, 4);
    expect(found!.offsetY).toBeCloseTo(6 / 1080, 4);

    // AnchorLockManager lifecycle: searching -> locked -> drift -> recalibrating
    const mgr = new AnchorLockManager(3000, 2);
    mgr.reset(true);
    expect(mgr.lockState).toBe('searching');

    const locked = mgr.tryLock(
      roi,
      { x: 100, y: 20, w: 60, h: 36 },
      { x: 100, y: 20, w: 20, h: 12 },
      ref,
      1920,
      1080,
      1000,
    );
    expect(locked).toBe(true);
    expect(mgr.lockState).toBe('locked');

    // Simulate anchor moving away (blank crop) across 2 periodic rechecks (at 4000ms and 7000ms)
    const blank = makeImage(20, 12, () => [10, 10, 10]);
    mgr.recheckLocked(blank, ref, 4000);
    expect(mgr.lockState).toBe('locked');
    mgr.recheckLocked(blank, ref, 7000);
    expect(mgr.lockState).toBe('recalibrating');
    expect(mgr.needsSearchRoi()).toBe(true);
  });
});
