import { describe, expect, it } from 'vitest';
import {
  GLYPH_HEIGHT,
  GLYPH_WIDTH,
  type ColorThreshold,
  type GlyphLabel,
  type GlyphTemplate,
  type RgbaImage,
} from '../src/shared/types.ts';
import { normalizeGlyph, uint8ArrayToBits } from '../src/worker/read/normalize.ts';
import { TemplateFieldReader } from '../src/worker/read/reader.ts';

/** Crisp 5x7 bitmap font used to synthesize realistic glyph templates & HUD crops. */
const FONT_5X7: Record<GlyphLabel, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  'k': ['10000', '10001', '10010', '11100', '10010', '10001', '10001'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
};

function buildTemplates(): GlyphTemplate[] {
  const scale = 3;
  return (Object.keys(FONT_5X7) as GlyphLabel[]).map((label) => {
    const rows = FONT_5X7[label];
    // Trim tight bbox just like the segmenter does
    let minX = 5;
    let maxX = -1;
    let minY = 7;
    let maxY = -1;
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 5; x++) {
        if (rows[y][x] === '1') {
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
      }
    }
    const bw = (maxX - minX + 1) * scale;
    const bh = (maxY - minY + 1) * scale;
    const data = new Uint8Array(bw * bh);
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        if (rows[y][x] === '1') {
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              data[((y - minY) * scale + sy) * bw + ((x - minX) * scale + sx)] = 1;
            }
          }
        }
      }
    }
    const norm = normalizeGlyph({ width: bw, height: bh, data });
    return {
      id: `tmpl-${label}`,
      label,
      width: GLYPH_WIDTH,
      height: GLYPH_HEIGHT,
      bits: uint8ArrayToBits(norm),
    };
  });
}

function renderTextCrop(
  text: string,
  fg: [number, number, number],
  bg: [number, number, number],
  cellW = 20,
  height = 28,
): RgbaImage {
  const width = text.length * cellW;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = bg[0];
    data[i * 4 + 1] = bg[1];
    data[i * 4 + 2] = bg[2];
    data[i * 4 + 3] = 255;
  }

  const scale = 3;
  for (let ci = 0; ci < text.length; ci++) {
    const ch = text[ci] as GlyphLabel;
    const rows = FONT_5X7[ch];
    if (!rows) continue;
    const ox = ci * cellW + Math.floor((cellW - 5 * scale) / 2);
    const oy = Math.floor((height - 7 * scale) / 2);
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 5; x++) {
        if (rows[y][x] === '1') {
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              const px = ox + x * scale + sx;
              const py = oy + y * scale + sy;
              const idx = (py * width + px) * 4;
              data[idx] = fg[0];
              data[idx + 1] = fg[1];
              data[idx + 2] = fg[2];
            }
          }
        }
      }
    }
  }
  return { width, height, data };
}

const WHITE_THRESH: ColorThreshold = { r: 245, g: 245, b: 245, maxDist: 80, minLuma: 150 };
const BLUE_THRESH: ColorThreshold = { r: 120, g: 205, b: 255, maxDist: 90, minLuma: 120 };

describe('TemplateFieldReader', () => {
  it('reads MM:SS timer using fixed 5-cell split and computes margin confidence', () => {
    const reader = new TemplateFieldReader(buildTemplates());
    const crop = renderTextCrop('12:34', [250, 250, 250], [18, 22, 30]);

    const res = reader.readField('timer', crop, WHITE_THRESH);
    expect(res.raw).toBe('12:34');
    expect(res.value).toBe(12 * 60 + 34);
    expect(res.confidence).toBeGreaterThan(0.05);
    expect(res.skipped).toBe(false);
  });

  it('reads single and multi-digit kills using connected components', () => {
    const reader = new TemplateFieldReader(buildTemplates());

    const crop1 = renderTextCrop('7', [120, 205, 255], [15, 20, 28]);
    const r1 = reader.readField('blueKills', crop1, BLUE_THRESH);
    expect(r1.raw).toBe('7');
    expect(r1.value).toBe(7);
    expect(r1.confidence).toBeGreaterThan(0.05);

    const crop2 = renderTextCrop('28', [120, 205, 255], [15, 20, 28]);
    const r2 = reader.readField('blueKills', crop2, BLUE_THRESH);
    expect(r2.raw).toBe('28');
    expect(r2.value).toBe(28);
    expect(r2.confidence).toBeGreaterThan(0.05);
  });

  it('skips matching when the thresholded crop hash is unchanged', () => {
    const reader = new TemplateFieldReader(buildTemplates());
    const crop = renderTextCrop('05:19', [250, 250, 250], [12, 16, 22]);

    const first = reader.readField('timer', crop, WHITE_THRESH);
    expect(first.skipped).toBe(false);
    expect(first.value).toBe(319);

    const second = reader.readField('timer', crop, WHITE_THRESH);
    expect(second.skipped).toBe(true);
    expect(second.value).toBe(319);
    expect(second.raw).toBe('05:19');
  });

  it('refuses blank or unreadable crops with null value and 0 confidence', () => {
    const reader = new TemplateFieldReader(buildTemplates());
    const blank = renderTextCrop('     ', [250, 250, 250], [12, 16, 22]);

    const res = reader.readField('timer', blank, WHITE_THRESH);
    expect(res.value).toBeNull();
    expect(res.confidence).toBe(0);
  });

  it('reads Phase 6 gold (with k and .), turrets, and lords', () => {
    const reader = new TemplateFieldReader(buildTemplates());
    const goldThresh: ColorThreshold = { r: 248, g: 215, b: 120, maxDist: 90, minLuma: 130 };

    const goldCrop = renderTextCrop('12.4k', [248, 215, 120], [15, 20, 28]);
    const g = reader.readField('blueGold', goldCrop, goldThresh);
    expect(g.raw).toBe('12.4k');
    expect(g.value).toBe(12400);
    expect(g.confidence).toBeGreaterThan(0.05);

    const turretCrop = renderTextCrop('4', [245, 245, 245], [15, 20, 28]);
    const t = reader.readField('blueTurrets', turretCrop, WHITE_THRESH);
    expect(t.raw).toBe('4');
    expect(t.value).toBe(4);

    const lordCrop = renderTextCrop('2', [245, 245, 245], [15, 20, 28]);
    const l = reader.readField('redLords', lordCrop, WHITE_THRESH);
    expect(l.raw).toBe('2');
    expect(l.value).toBe(2);
  });
});
