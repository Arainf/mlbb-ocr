import { parseTimerString } from '../../shared/profile.ts';
import type {
  ColorThreshold,
  FieldName,
  FieldReadResult,
  GlyphLabel,
  GlyphTemplate,
  RgbaImage,
} from '../../shared/types.ts';
import { hashBinaryImage } from './hash.ts';
import { compileTemplates, matchGlyph, type CompiledTemplate } from './match.ts';
import { normalizeGlyph, uint8ArrayToBits } from './normalize.ts';
import { segmentConnectedComponents, segmentTimerFixedCells, type GlyphBox } from './segment.ts';
import { thresholdCrop, type BinaryImage } from './threshold.ts';

const DIGIT_LABELS: ReadonlySet<GlyphLabel> = new Set([
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
]);
const COLON_LABELS: ReadonlySet<GlyphLabel> = new Set([':']);

export interface ExtractedGlyph {
  index: number;
  box: GlyphBox;
  normalized: Uint8Array;
  bits: string;
}

/**
 * Helper used by both the reader and the /calibrate Template tool
 * so glyph extraction is identical everywhere.
 */
export function extractFieldGlyphs(
  rgba: RgbaImage,
  field: FieldName,
  threshold: ColorThreshold,
): { binary: BinaryImage; glyphs: ExtractedGlyph[] } {
  const binary = thresholdCrop(rgba, threshold);
  const boxes =
    field === 'timer'
      ? segmentTimerFixedCells(binary, 5)
      : segmentConnectedComponents(binary);

  const glyphs: ExtractedGlyph[] = boxes.map((box, index) => {
    const normalized = normalizeGlyph(box.bitmap);
    return {
      index,
      box,
      normalized,
      bits: uint8ArrayToBits(normalized),
    };
  });

  return { binary, glyphs };
}

export class TemplateFieldReader {
  private compiled: CompiledTemplate[] = [];
  private lastHash: Partial<Record<FieldName, number>> = {};
  private lastResult: Partial<Record<FieldName, FieldReadResult>> = {};

  constructor(templates: readonly GlyphTemplate[] = []) {
    this.setTemplates(templates);
  }

  setTemplates(templates: readonly GlyphTemplate[]): void {
    this.compiled = compileTemplates(templates);
    this.resetCache();
  }

  resetCache(): void {
    this.lastHash = {};
    this.lastResult = {};
  }

  readField(
    field: FieldName,
    rgba: RgbaImage,
    threshold: ColorThreshold,
  ): FieldReadResult {
    const t0 = performance.now();
    const binary = thresholdCrop(rgba, threshold);
    const hash = hashBinaryImage(binary);

    const prevHash = this.lastHash[field];
    const prevResult = this.lastResult[field];
    if (prevHash !== undefined && prevHash === hash && prevResult) {
      return {
        ...prevResult,
        ms: performance.now() - t0,
        skipped: true,
      };
    }

    const result = this.readBinaryField(field, binary, t0);
    this.lastHash[field] = hash;
    this.lastResult[field] = result;
    return result;
  }

  private readBinaryField(field: FieldName, binary: BinaryImage, t0: number): FieldReadResult {
    if (this.compiled.length === 0) {
      return {
        field,
        raw: '',
        value: null,
        confidence: 0,
        ms: performance.now() - t0,
        skipped: false,
      };
    }

    if (field === 'timer') {
      const boxes = segmentTimerFixedCells(binary, 5);
      let raw = '';
      let minConf = 1;
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        if (box.pixelCount === 0) {
          return {
            field,
            raw,
            value: null,
            confidence: 0,
            ms: performance.now() - t0,
            skipped: false,
          };
        }
        const norm = normalizeGlyph(box.bitmap);
        const allowed = i === 2 ? COLON_LABELS : DIGIT_LABELS;
        const m = matchGlyph(norm, this.compiled, allowed);
        if (!m.label) {
          return {
            field,
            raw,
            value: null,
            confidence: 0,
            ms: performance.now() - t0,
            skipped: false,
          };
        }
        raw += m.label;
        // Colon only has 1 class in COLON_LABELS; don't let colon artificially cap or inflate confidence:
        // Score colon against all templates for true margin check.
        if (i === 2) {
          const colonAll = matchGlyph(norm, this.compiled);
          const colonConf = colonAll.label === ':' ? colonAll.confidence : 0;
          if (colonConf < minConf) minConf = colonConf;
        } else if (m.confidence < minConf) {
          minConf = m.confidence;
        }
      }

      const value = parseTimerString(raw);
      return {
        field,
        raw,
        value,
        confidence: value === null ? 0 : minConf,
        ms: performance.now() - t0,
        skipped: false,
      };
    }

    // Team kills (blueKills / redKills): 1 to 3 digits via connected components
    const boxes = segmentConnectedComponents(binary);
    if (boxes.length === 0 || boxes.length > 3) {
      return {
        field,
        raw: '',
        value: null,
        confidence: 0,
        ms: performance.now() - t0,
        skipped: false,
      };
    }

    let raw = '';
    let minConf = 1;
    for (const box of boxes) {
      const norm = normalizeGlyph(box.bitmap);
      const m = matchGlyph(norm, this.compiled, DIGIT_LABELS);
      if (!m.label) {
        return {
          field,
          raw,
          value: null,
          confidence: 0,
          ms: performance.now() - t0,
          skipped: false,
        };
      }
      raw += m.label;
      if (m.confidence < minConf) minConf = m.confidence;
    }

    const parsed = /^\d{1,3}$/.test(raw) ? Number(raw) : null;
    return {
      field,
      raw,
      value: parsed,
      confidence: parsed === null ? 0 : minConf,
      ms: performance.now() - t0,
      skipped: false,
    };
  }
}
