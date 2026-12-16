import { percentile } from './stats.ts';
import {
  FIELD_NAMES,
  type FieldName,
  type LabelRow,
  type ValidatedFieldState,
} from './types.ts';

export interface WrongAcceptedCase {
  t: number;
  field: FieldName;
  expected: number;
  actual: number;
  confidence: number;
  raw: string;
  cropDataUrl?: string;
}

export interface FieldEvalSummary {
  field: FieldName;
  totalLabelledReads: number;
  acceptedReads: number;
  refusedReads: number;
  refusedRate: number;
  wrongButAccepted: number;
  wrongButAcceptedRate: number;
}

export interface HarnessReport {
  framesEvaluated: number;
  medianMs: number;
  p99Ms: number;
  byField: Record<FieldName, FieldEvalSummary>;
  overall: {
    totalLabelledReads: number;
    acceptedReads: number;
    refusedReads: number;
    refusedRate: number;
    wrongButAccepted: number;
    wrongButAcceptedRate: number;
    hasStatisticalPower: boolean;
  };
  wrongCases: WrongAcceptedCase[];
}

export class HarnessEvaluator {
  private readonly frameDurations: number[] = [];
  private readonly counts: Record<
    FieldName,
    { total: number; accepted: number; refused: number; wrong: number }
  >;
  private readonly wrongCases: WrongAcceptedCase[] = [];

  constructor() {
    this.counts = {} as Record<
      FieldName,
      { total: number; accepted: number; refused: number; wrong: number }
    >;
    for (const field of FIELD_NAMES) {
      this.counts[field] = { total: 0, accepted: 0, refused: 0, wrong: 0 };
    }
  }

  recordFrame(
    label: LabelRow,
    validated: Record<FieldName, ValidatedFieldState>,
    frameMs: number,
    getCropDataUrl?: (field: FieldName) => string | undefined,
  ): void {
    this.frameDurations.push(frameMs);

    if (!label.hud) {
      for (const field of FIELD_NAMES) {
        const v = validated[field];
        if (v.status === 'ok' && v.value !== null) {
          this.counts[field].total += 1;
          this.counts[field].accepted += 1;
          this.counts[field].wrong += 1;
          this.wrongCases.push({
            t: label.t,
            field,
            expected: -1,
            actual: v.value,
            confidence: v.confidence,
            raw: v.raw,
            cropDataUrl: getCropDataUrl?.(field),
          });
        }
      }
      return;
    }

    for (const field of FIELD_NAMES) {
      const expected = label[field];
      if (expected === null || expected === undefined) continue;

      const c = this.counts[field];
      c.total += 1;

      const v = validated[field];
      if (v.status === 'ok' && v.value !== null) {
        c.accepted += 1;
        if (v.value !== expected) {
          c.wrong += 1;
          this.wrongCases.push({
            t: label.t,
            field,
            expected,
            actual: v.value,
            confidence: v.confidence,
            raw: v.raw,
            cropDataUrl: getCropDataUrl?.(field),
          });
        }
      } else {
        c.refused += 1;
      }
    }
  }

  buildReport(): HarnessReport {
    const byField = {} as Record<FieldName, FieldEvalSummary>;
    let total = 0;
    let accepted = 0;
    let refused = 0;
    let wrong = 0;

    for (const field of FIELD_NAMES) {
      const c = this.counts[field];
      total += c.total;
      accepted += c.accepted;
      refused += c.refused;
      wrong += c.wrong;
      byField[field] = {
        field,
        totalLabelledReads: c.total,
        acceptedReads: c.accepted,
        refusedReads: c.refused,
        refusedRate: c.total > 0 ? c.refused / c.total : 0,
        wrongButAccepted: c.wrong,
        wrongButAcceptedRate: c.accepted > 0 ? c.wrong / c.accepted : 0,
      };
    }

    return {
      framesEvaluated: this.frameDurations.length,
      medianMs: percentile(this.frameDurations, 0.5),
      p99Ms: percentile(this.frameDurations, 0.99),
      byField,
      overall: {
        totalLabelledReads: total,
        acceptedReads: accepted,
        refusedReads: refused,
        refusedRate: total > 0 ? refused / total : 0,
        wrongButAccepted: wrong,
        wrongButAcceptedRate: accepted > 0 ? wrong / accepted : 0,
        hasStatisticalPower: accepted >= 3000,
      },
      wrongCases: [...this.wrongCases],
    };
  }
}
