import { parseKdaString, parseLevelString } from '../../shared/profile.ts';
import {
  PLAYER_COUNT,
  type ColorThreshold,
  type GlyphLabel,
  type GlyphTemplate,
  type PlayerReadResult,
  type RgbaImage,
} from '../../shared/types.ts';
import { hashBinaryImage } from './hash.ts';
import { compileTemplates, matchGlyph, type CompiledTemplate } from './match.ts';
import { normalizeGlyph } from './normalize.ts';
import type { OnnxGlyphClassifier } from './onnxClassifier.ts';
import { segmentConnectedComponents } from './segment.ts';
import { thresholdCrop } from './threshold.ts';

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
const KDA_LABELS: ReadonlySet<GlyphLabel> = new Set([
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
  '/',
]);

export interface PlayerCropInput {
  index: number;
  kda?: RgbaImage;
  level?: RgbaImage;
}

/**
 * Reads per-player KDA (round-robin 2 players/frame) and levels (1/s)
 * using either templates or a loaded OnnxGlyphClassifier (batched per frame).
 */
export class PlayerFieldReader {
  private compiled: CompiledTemplate[] = [];
  private kdaCursor = 0;
  private lastLevelAt: number | null = null;
  private lastKdaHash = new Map<number, number>();
  private lastKdaRead = new Map<number, NonNullable<PlayerReadResult['kda']>>();
  private lastLevelHash = new Map<number, number>();
  private lastLevelRead = new Map<number, NonNullable<PlayerReadResult['level']>>();

  constructor(templates: readonly GlyphTemplate[] = []) {
    this.setTemplates(templates);
  }

  setTemplates(templates: readonly GlyphTemplate[]): void {
    this.compiled = compileTemplates(templates);
    this.reset();
  }

  reset(): void {
    this.kdaCursor = 0;
    this.lastLevelAt = null;
    this.lastKdaHash.clear();
    this.lastKdaRead.clear();
    this.lastLevelHash.clear();
    this.lastLevelRead.clear();
  }

  /**
   * Returns the next 2 player indices for KDA reading (round-robin 2 players/frame)
   * and whether all 10 player levels are due (1/s).
   */
  nextSchedule(tMs: number): { kdaPlayers: [number, number]; readLevels: boolean } {
    const a = this.kdaCursor % PLAYER_COUNT;
    const b = (this.kdaCursor + 1) % PLAYER_COUNT;
    this.kdaCursor = (this.kdaCursor + 2) % PLAYER_COUNT;

    const readLevels = this.lastLevelAt === null || tMs - this.lastLevelAt >= 999.5;
    if (readLevels) {
      this.lastLevelAt = tMs;
    }

    return { kdaPlayers: [a, b], readLevels };
  }

  /**
   * Synchronous template-only reader for scheduled player crops.
   */
  readSync(
    inputs: readonly PlayerCropInput[],
    thresholds: { kda: ColorThreshold; level: ColorThreshold },
  ): PlayerReadResult[] {
    return inputs.map((inp) => {
      const out: PlayerReadResult = { index: inp.index };
      if (inp.kda) {
        out.kda = this.readKdaWithTemplates(inp.index, inp.kda, thresholds.kda);
      }
      if (inp.level) {
        out.level = this.readLevelWithTemplates(inp.index, inp.level, thresholds.level);
      }
      return out;
    });
  }

  /**
   * Async reader that uses OnnxGlyphClassifier when loaded (batching all glyphs
   * of the frame into a single ONNX call) or falls back to templates.
   */
  async readWithOptionalOnnx(
    inputs: readonly PlayerCropInput[],
    thresholds: { kda: ColorThreshold; level: ColorThreshold },
    onnx?: OnnxGlyphClassifier | null,
  ): Promise<PlayerReadResult[]> {
    if (!onnx || !onnx.isLoaded) {
      return this.readSync(inputs, thresholds);
    }

    const t0 = performance.now();
    interface PendingItem {
      resultIdx: number;
      kind: 'kda' | 'level';
      playerIdx: number;
      hash: number;
      glyphStart: number;
      glyphCount: number;
    }

    const results: PlayerReadResult[] = inputs.map((inp) => ({ index: inp.index }));
    const batchGlyphs: Uint8Array[] = [];
    const pending: PendingItem[] = [];

    for (let i = 0; i < inputs.length; i++) {
      const inp = inputs[i];
      if (inp.kda) {
        const bin = thresholdCrop(inp.kda, thresholds.kda);
        const hash = hashBinaryImage(bin);
        const prev = this.lastKdaRead.get(inp.index);
        if (this.lastKdaHash.get(inp.index) === hash && prev) {
          results[i].kda = { ...prev, ms: 0, skipped: true };
        } else {
          const boxes = segmentConnectedComponents(bin, 4, 0.2);
          if (boxes.length < 5 || boxes.length > 8) {
            const res = { raw: '', value: null, confidence: 0, ms: 0, skipped: false };
            this.lastKdaHash.set(inp.index, hash);
            this.lastKdaRead.set(inp.index, res);
            results[i].kda = res;
          } else {
            const start = batchGlyphs.length;
            for (const box of boxes) batchGlyphs.push(normalizeGlyph(box.bitmap));
            pending.push({
              resultIdx: i,
              kind: 'kda',
              playerIdx: inp.index,
              hash,
              glyphStart: start,
              glyphCount: boxes.length,
            });
          }
        }
      }

      if (inp.level) {
        const bin = thresholdCrop(inp.level, thresholds.level);
        const hash = hashBinaryImage(bin);
        const prev = this.lastLevelRead.get(inp.index);
        if (this.lastLevelHash.get(inp.index) === hash && prev) {
          results[i].level = { ...prev, ms: 0, skipped: true };
        } else {
          const boxes = segmentConnectedComponents(bin, 4, 0.25);
          if (boxes.length === 0 || boxes.length > 2) {
            const res = { raw: '', value: null, confidence: 0, ms: 0, skipped: false };
            this.lastLevelHash.set(inp.index, hash);
            this.lastLevelRead.set(inp.index, res);
            results[i].level = res;
          } else {
            const start = batchGlyphs.length;
            for (const box of boxes) batchGlyphs.push(normalizeGlyph(box.bitmap));
            pending.push({
              resultIdx: i,
              kind: 'level',
              playerIdx: inp.index,
              hash,
              glyphStart: start,
              glyphCount: boxes.length,
            });
          }
        }
      }
    }

    if (batchGlyphs.length > 0) {
      const preds = await onnx.classifyBatch(batchGlyphs);
      const elapsed = performance.now() - t0;
      const perItemMs = pending.length > 0 ? elapsed / pending.length : elapsed;

      for (const item of pending) {
        let raw = '';
        let minConf = 1;
        let failed = false;
        for (let k = 0; k < item.glyphCount; k++) {
          const p = preds[item.glyphStart + k];
          if (!p || !p.label) {
            failed = true;
            break;
          }
          raw += p.label;
          if (p.confidence < minConf) minConf = p.confidence;
        }

        if (item.kind === 'kda') {
          const val = failed ? null : parseKdaString(raw);
          const res = {
            raw,
            value: val,
            confidence: val ? minConf : 0,
            ms: perItemMs,
            skipped: false,
          };
          this.lastKdaHash.set(item.playerIdx, item.hash);
          this.lastKdaRead.set(item.playerIdx, res);
          results[item.resultIdx].kda = res;
        } else {
          const val = failed ? null : parseLevelString(raw);
          const res = {
            raw,
            value: val,
            confidence: val !== null ? minConf : 0,
            ms: perItemMs,
            skipped: false,
          };
          this.lastLevelHash.set(item.playerIdx, item.hash);
          this.lastLevelRead.set(item.playerIdx, res);
          results[item.resultIdx].level = res;
        }
      }
    }

    return results;
  }

  private readKdaWithTemplates(
    playerIdx: number,
    rgba: RgbaImage,
    threshold: ColorThreshold,
  ): NonNullable<PlayerReadResult['kda']> {
    const t0 = performance.now();
    const bin = thresholdCrop(rgba, threshold);
    const hash = hashBinaryImage(bin);
    const prev = this.lastKdaRead.get(playerIdx);
    if (this.lastKdaHash.get(playerIdx) === hash && prev) {
      return { ...prev, ms: performance.now() - t0, skipped: true };
    }

    const boxes = segmentConnectedComponents(bin, 4, 0.2);
    if (this.compiled.length === 0 || boxes.length < 5 || boxes.length > 8) {
      const res = { raw: '', value: null, confidence: 0, ms: performance.now() - t0, skipped: false };
      this.lastKdaHash.set(playerIdx, hash);
      this.lastKdaRead.set(playerIdx, res);
      return res;
    }

    let raw = '';
    let minConf = 1;
    for (const box of boxes) {
      const m = matchGlyph(normalizeGlyph(box.bitmap), this.compiled, KDA_LABELS);
      if (!m.label) {
        const res = { raw, value: null, confidence: 0, ms: performance.now() - t0, skipped: false };
        this.lastKdaHash.set(playerIdx, hash);
        this.lastKdaRead.set(playerIdx, res);
        return res;
      }
      raw += m.label;
      if (m.confidence < minConf) minConf = m.confidence;
    }

    const value = parseKdaString(raw);
    const res = {
      raw,
      value,
      confidence: value ? minConf : 0,
      ms: performance.now() - t0,
      skipped: false,
    };
    this.lastKdaHash.set(playerIdx, hash);
    this.lastKdaRead.set(playerIdx, res);
    return res;
  }

  private readLevelWithTemplates(
    playerIdx: number,
    rgba: RgbaImage,
    threshold: ColorThreshold,
  ): NonNullable<PlayerReadResult['level']> {
    const t0 = performance.now();
    const bin = thresholdCrop(rgba, threshold);
    const hash = hashBinaryImage(bin);
    const prev = this.lastLevelRead.get(playerIdx);
    if (this.lastLevelHash.get(playerIdx) === hash && prev) {
      return { ...prev, ms: performance.now() - t0, skipped: true };
    }

    const boxes = segmentConnectedComponents(bin, 4, 0.25);
    if (this.compiled.length === 0 || boxes.length === 0 || boxes.length > 2) {
      const res = { raw: '', value: null, confidence: 0, ms: performance.now() - t0, skipped: false };
      this.lastLevelHash.set(playerIdx, hash);
      this.lastLevelRead.set(playerIdx, res);
      return res;
    }

    let raw = '';
    let minConf = 1;
    for (const box of boxes) {
      const m = matchGlyph(normalizeGlyph(box.bitmap), this.compiled, DIGIT_LABELS);
      if (!m.label) {
        const res = { raw, value: null, confidence: 0, ms: performance.now() - t0, skipped: false };
        this.lastLevelHash.set(playerIdx, hash);
        this.lastLevelRead.set(playerIdx, res);
        return res;
      }
      raw += m.label;
      if (m.confidence < minConf) minConf = m.confidence;
    }

    const value = parseLevelString(raw);
    const res = {
      raw,
      value,
      confidence: value !== null ? minConf : 0,
      ms: performance.now() - t0,
      skipped: false,
    };
    this.lastLevelHash.set(playerIdx, hash);
    this.lastLevelRead.set(playerIdx, res);
    return res;
  }
}
