import { GLYPH_HEIGHT, GLYPH_WIDTH, type GlyphLabel } from '../../shared/types.ts';

/**
 * Class order matching the Colab GlyphNet specification:
 * 0..9 -> '0'..'9', 10 -> '/', 11 -> 'reject'.
 */
export const ONNX_CLASS_LABELS: readonly (GlyphLabel | 'reject')[] = [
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
  'reject',
] as const;

export const ONNX_INPUT_DIM = 24;

export interface OnnxGlyphPrediction {
  label: GlyphLabel | null;
  confidence: number;
  className: GlyphLabel | 'reject';
}

/**
 * Compute softmax over a single logit vector and return top1 - top2 margin as confidence.
 */
export function softmaxMargin(logits: ArrayLike<number>, offset = 0, nClasses = 12): {
  bestIdx: number;
  top1: number;
  top2: number;
  margin: number;
} {
  let maxLogit = -Infinity;
  for (let i = 0; i < nClasses; i++) {
    const v = logits[offset + i];
    if (v > maxLogit) maxLogit = v;
  }

  let sumExp = 0;
  const probs = new Float32Array(nClasses);
  for (let i = 0; i < nClasses; i++) {
    const e = Math.exp(logits[offset + i] - maxLogit);
    probs[i] = e;
    sumExp += e;
  }

  let bestIdx = 0;
  let top1 = -1;
  let top2 = -1;
  for (let i = 0; i < nClasses; i++) {
    const p = sumExp > 0 ? probs[i] / sumExp : 0;
    if (p > top1) {
      top2 = top1;
      top1 = p;
      bestIdx = i;
    } else if (p > top2) {
      top2 = p;
    }
  }

  const margin = Math.max(0, top1 - Math.max(0, top2));
  return { bestIdx, top1, top2: Math.max(0, top2), margin };
}

/**
 * Pack a batch of 16x24 binary glyphs into a (batch, 1, 24, 24) Float32Array
 * centered horizontally in 24x24 with values in 0..1.
 */
export function packGlyphBatch24x24(glyphs: readonly Uint8Array[]): Float32Array {
  const batch = glyphs.length;
  const planeSize = ONNX_INPUT_DIM * ONNX_INPUT_DIM;
  const out = new Float32Array(batch * planeSize);
  const padX = Math.floor((ONNX_INPUT_DIM - GLYPH_WIDTH) / 2); // 4px each side

  for (let b = 0; b < batch; b++) {
    const g = glyphs[b];
    const base = b * planeSize;
    for (let y = 0; y < GLYPH_HEIGHT; y++) {
      for (let x = 0; x < GLYPH_WIDTH; x++) {
        if (g[y * GLYPH_WIDTH + x]) {
          out[base + y * ONNX_INPUT_DIM + (x + padX)] = 1.0;
        }
      }
    }
  }
  return out;
}

type OrtModule = typeof import('onnxruntime-web/wasm');
type OrtSession = import('onnxruntime-web/wasm').InferenceSession;

/**
 * Optional ONNX Runtime Web (WASM backend) glyph classifier.
 * Batches all glyphs of a frame into a single session.run() call.
 */
export class OnnxGlyphClassifier {
  private ort: OrtModule | null = null;
  private session: OrtSession | null = null;

  get isLoaded(): boolean {
    return this.session !== null;
  }

  async load(modelData: ArrayBuffer | Uint8Array | string, wasmPaths?: string): Promise<void> {
    const ort = await import('onnxruntime-web/wasm');
    if (wasmPaths) {
      ort.env.wasm.wasmPaths = wasmPaths;
    }
    this.ort = ort;
    const input = modelData instanceof ArrayBuffer ? new Uint8Array(modelData) : modelData;
    this.session = await ort.InferenceSession.create(input as Uint8Array, {
      executionProviders: ['wasm'],
    });
  }

  unload(): void {
    this.session = null;
  }

  async classifyBatch(glyphs: readonly Uint8Array[]): Promise<OnnxGlyphPrediction[]> {
    if (!this.session || !this.ort || glyphs.length === 0) {
      return [];
    }

    const batch = glyphs.length;
    const tensorData = packGlyphBatch24x24(glyphs);
    const inputName = this.session.inputNames[0] ?? 'x';
    const outputName = this.session.outputNames[0] ?? 'logits';
    const inputTensor = new this.ort.Tensor('float32', tensorData, [
      batch,
      1,
      ONNX_INPUT_DIM,
      ONNX_INPUT_DIM,
    ]);

    const outputs = await this.session.run({ [inputName]: inputTensor });
    const logitsTensor = outputs[outputName];
    const logits = logitsTensor.data as Float32Array;
    const nClasses = ONNX_CLASS_LABELS.length;

    const results: OnnxGlyphPrediction[] = [];
    for (let b = 0; b < batch; b++) {
      const { bestIdx, margin } = softmaxMargin(logits, b * nClasses, nClasses);
      const className = ONNX_CLASS_LABELS[bestIdx] ?? 'reject';
      if (className === 'reject') {
        results.push({ label: null, confidence: 0, className });
      } else {
        results.push({ label: className, confidence: margin, className });
      }
    }
    return results;
  }
}
