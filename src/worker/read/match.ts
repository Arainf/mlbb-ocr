import { GLYPH_HEIGHT, GLYPH_WIDTH, type GlyphLabel, type GlyphTemplate } from '../../shared/types.ts';
import { bitsToUint8Array } from './normalize.ts';

export interface CompiledTemplate {
  id: string;
  label: GlyphLabel;
  data: Uint8Array;
}

export interface GlyphMatchResult {
  label: GlyphLabel | null;
  bestScore: number;
  secondBestScore: number;
  confidence: number;
}

export function compileTemplates(templates: readonly GlyphTemplate[]): CompiledTemplate[] {
  const expected = GLYPH_WIDTH * GLYPH_HEIGHT;
  return templates
    .filter((t) => t.width === GLYPH_WIDTH && t.height === GLYPH_HEIGHT && t.bits.length === expected)
    .map((t) => ({
      id: t.id,
      label: t.label,
      data: bitsToUint8Array(t.bits, expected),
    }));
}

/**
 * Normalized pixel agreement between two 16x24 binary glyphs in [0, 1].
 */
export function pixelAgreement(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let agree = 0;
  for (let i = 0; i < len; i++) {
    if (a[i] === b[i]) agree++;
  }
  return agree / len;
}

/**
 * Match a normalized 16x24 glyph against compiled templates.
 * When multiple templates exist for the same class, keeps the highest score per class.
 * Confidence = bestClassScore - secondBestClassScore.
 */
export function matchGlyph(
  glyph: Uint8Array,
  templates: readonly CompiledTemplate[],
  allowedLabels?: ReadonlySet<GlyphLabel>,
): GlyphMatchResult {
  if (templates.length === 0) {
    return { label: null, bestScore: 0, secondBestScore: 0, confidence: 0 };
  }

  // Reject completely blank glyphs
  let fgCount = 0;
  for (let i = 0; i < glyph.length; i++) {
    if (glyph[i]) fgCount++;
  }
  if (fgCount === 0) {
    return { label: null, bestScore: 0, secondBestScore: 0, confidence: 0 };
  }

  const bestByClass = new Map<GlyphLabel, number>();
  for (const tmpl of templates) {
    if (allowedLabels && !allowedLabels.has(tmpl.label)) continue;
    const score = pixelAgreement(glyph, tmpl.data);
    const prev = bestByClass.get(tmpl.label);
    if (prev === undefined || score > prev) {
      bestByClass.set(tmpl.label, score);
    }
  }

  if (bestByClass.size === 0) {
    return { label: null, bestScore: 0, secondBestScore: 0, confidence: 0 };
  }

  let bestLabel: GlyphLabel | null = null;
  let bestScore = -1;
  let secondBestScore = 0;

  for (const [label, score] of bestByClass.entries()) {
    if (score > bestScore) {
      secondBestScore = bestScore < 0 ? 0 : bestScore;
      bestScore = score;
      bestLabel = label;
    } else if (score > secondBestScore) {
      secondBestScore = score;
    }
  }

  const confidence = Math.max(0, bestScore - secondBestScore);
  return {
    label: bestLabel,
    bestScore,
    secondBestScore,
    confidence,
  };
}
