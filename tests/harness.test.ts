import { describe, expect, it } from 'vitest';
import { HarnessEvaluator } from '../src/shared/harnessEval.ts';
import {
  autoLabelTimer,
  fillKillStretches,
  findKillTransitionIndices,
  parseLabelsJsonl,
  serializeLabelsJsonl,
} from '../src/shared/labels.ts';
import type { FieldName, LabelRow, ValidatedFieldState } from '../src/shared/types.ts';

function validatedRow(
  t: number,
  timer: [number | null, 'ok' | 'held' | 'stale' | 'hidden'],
  blue: [number | null, 'ok' | 'held' | 'stale' | 'hidden'],
  red: [number | null, 'ok' | 'held' | 'stale' | 'hidden'],
): Record<FieldName, ValidatedFieldState> {
  return {
    timer: { field: 'timer', value: timer[0], status: timer[1], t, confidence: 0.3, raw: '' },
    blueKills: { field: 'blueKills', value: blue[0], status: blue[1], t, confidence: 0.3, raw: '' },
    redKills: { field: 'redKills', value: red[0], status: red[1], t, confidence: 0.3, raw: '' },
    blueGold: { field: 'blueGold', value: null, status: 'held', t, confidence: 0, raw: '' },
    redGold: { field: 'redGold', value: null, status: 'held', t, confidence: 0, raw: '' },
    blueTurrets: { field: 'blueTurrets', value: null, status: 'held', t, confidence: 0, raw: '' },
    redTurrets: { field: 'redTurrets', value: null, status: 'held', t, confidence: 0, raw: '' },
    blueLords: { field: 'blueLords', value: null, status: 'held', t, confidence: 0, raw: '' },
    redLords: { field: 'redLords', value: null, status: 'held', t, confidence: 0, raw: '' },
  };
}

describe('Labels and HarnessEvaluator', () => {
  it('round-trips JSONL labels cleanly', () => {
    const rows: LabelRow[] = [
      { t: 0, timer: 10, blueKills: 0, redKills: 0, hud: true },
      { t: 0.5, timer: null, blueKills: null, redKills: null, hud: false },
      { t: 1.0, timer: 11, blueKills: 1, redKills: 0, hud: true },
    ];
    const jsonl = serializeLabelsJsonl(rows);
    expect(parseLabelsJsonl(jsonl)).toEqual(rows);
  });

  it('auto-labels timer from one anchor and flags reader disagreements', () => {
    const rows: LabelRow[] = [
      { t: 0, timer: null, blueKills: 0, redKills: 0, hud: true },
      { t: 1, timer: null, blueKills: 0, redKills: 0, hud: true },
      { t: 2, timer: null, blueKills: 0, redKills: 0, hud: true },
      { t: 3, timer: null, blueKills: null, redKills: null, hud: false },
    ];
    const readerPreds = [10, 11, 99, null];
    const res = autoLabelTimer(rows, 0, 10, readerPreds);

    expect(res.rows.map((r) => r.timer)).toEqual([10, 11, 12, null]);
    expect(res.flaggedIndices).toEqual([2]);
  });

  it('finds kill transition frames and fills stretches between confirmed values', () => {
    const preds = [0, 0, 0, 1, 1, 2, 2];
    const transitions = findKillTransitionIndices(preds);
    expect(transitions).toEqual([0, 3, 5]);

    const rows: LabelRow[] = preds.map((_, i) => ({
      t: i * 0.5,
      timer: i,
      blueKills: null,
      redKills: null,
      hud: true,
    }));
    const filled = fillKillStretches(rows, 'blueKills', [
      { index: 0, value: 0 },
      { index: 3, value: 1 },
      { index: 5, value: 2 },
    ]);
    expect(filled.map((r) => r.blueKills)).toEqual([0, 0, 0, 1, 1, 2, 2]);
  });

  it('computes wrong-but-accepted rate, refused rate, and latency percentiles', () => {
    const ev = new HarnessEvaluator();
    // Frame 1: all 3 correct
    ev.recordFrame(
      { t: 0, timer: 10, blueKills: 1, redKills: 0, hud: true },
      validatedRow(0, [10, 'ok'], [1, 'ok'], [0, 'ok']),
      2.5,
    );
    // Frame 2: timer wrong-but-accepted, blueKills refused (held), redKills correct
    ev.recordFrame(
      { t: 0.5, timer: 11, blueKills: 1, redKills: 0, hud: true },
      validatedRow(500, [19, 'ok'], [1, 'held'], [0, 'ok']),
      4.5,
    );

    const report = ev.buildReport();
    expect(report.framesEvaluated).toBe(2);
    expect(report.overall.totalLabelledReads).toBe(6);
    expect(report.overall.acceptedReads).toBe(5);
    expect(report.overall.refusedReads).toBe(1);
    expect(report.overall.wrongButAccepted).toBe(1);
    expect(report.overall.wrongButAcceptedRate).toBeCloseTo(1 / 5);
    expect(report.overall.refusedRate).toBeCloseTo(1 / 6);
    expect(report.overall.hasStatisticalPower).toBe(false);
    expect(report.wrongCases).toHaveLength(1);
    expect(report.wrongCases[0].field).toBe('timer');
  });
});
