import { describe, expect, it } from 'vitest';
import { compareAnchor, createAnchorReference } from '../src/shared/anchor.ts';
import type { RgbaImage } from '../src/shared/types.ts';

function makePatternImage(w: number, h: number, fn: (x: number, y: number) => [number, number, number]): RgbaImage {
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

describe('HUD anchor check', () => {
  it('detects visible HUD on matching or slightly noisy anchor crop', () => {
    const refImg = makePatternImage(24, 16, (x, y) =>
      (x + y) % 2 === 0 ? [220, 200, 120] : [30, 40, 60],
    );
    const ref = createAnchorReference(refImg, 0.85);

    const exact = compareAnchor(refImg, ref);
    expect(exact.visible).toBe(true);
    expect(exact.similarity).toBeGreaterThan(0.99);

    const noisyImg = makePatternImage(24, 16, (x, y) =>
      (x + y) % 2 === 0 ? [210, 192, 115] : [36, 45, 65],
    );
    const noisy = compareAnchor(noisyImg, ref);
    expect(noisy.visible).toBe(true);
    expect(noisy.similarity).toBeGreaterThan(0.9);
  });

  it('marks HUD hidden on dark loading screen or inverted/shop overlay', () => {
    const refImg = makePatternImage(24, 16, (x) =>
      x < 12 ? [230, 210, 140] : [25, 35, 55],
    );
    const ref = createAnchorReference(refImg, 0.85);

    const blackScreen = makePatternImage(24, 16, () => [10, 10, 12]);
    const resDark = compareAnchor(blackScreen, ref);
    expect(resDark.visible).toBe(false);

    const inverted = makePatternImage(24, 16, (x) =>
      x < 12 ? [25, 35, 55] : [230, 210, 140],
    );
    const resInv = compareAnchor(inverted, ref);
    expect(resInv.visible).toBe(false);
  });
});
