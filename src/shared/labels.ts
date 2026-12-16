import type { LabelRow } from './types.ts';

export function serializeLabelsJsonl(rows: readonly LabelRow[]): string {
  return rows
    .slice()
    .sort((a, b) => a.t - b.t)
    .map((r) => JSON.stringify(r))
    .join('\n') + (rows.length ? '\n' : '');
}

export function parseLabelsJsonl(text: string): LabelRow[] {
  const rows: LabelRow[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const obj = JSON.parse(line) as Partial<LabelRow>;
    if (typeof obj.t !== 'number' || !Number.isFinite(obj.t)) continue;
    rows.push({
      t: Number(obj.t.toFixed(3)),
      timer: typeof obj.timer === 'number' ? Math.round(obj.timer) : null,
      blueKills: typeof obj.blueKills === 'number' ? Math.round(obj.blueKills) : null,
      redKills: typeof obj.redKills === 'number' ? Math.round(obj.redKills) : null,
      hud: Boolean(obj.hud),
    });
  }
  rows.sort((a, b) => a.t - b.t);
  return rows;
}

export interface AutoTimerResult {
  rows: LabelRow[];
  /** Indices of rows where the reader's prediction disagrees with the clock-derived timer. */
  flaggedIndices: number[];
}

/**
 * Auto-label timer values across all HUD-visible rows from a single confirmed anchor frame.
 * Flags any row where the reader's raw prediction differs from the clock-derived timer.
 */
export function autoLabelTimer(
  rows: readonly LabelRow[],
  anchorT: number,
  anchorTimerSec: number,
  readerTimers: readonly (number | null)[],
): AutoTimerResult {
  const flaggedIndices: number[] = [];
  const nextRows = rows.map((row, idx) => {
    if (!row.hud) {
      return { ...row, timer: null };
    }
    const expected = Math.max(0, Math.round(anchorTimerSec + (row.t - anchorT)));
    const read = readerTimers[idx];
    if (read !== null && read !== undefined && read !== expected) {
      flaggedIndices.push(idx);
    }
    return { ...row, timer: expected };
  });
  return { rows: nextRows, flaggedIndices };
}

/**
 * Find frame indices where a kill count reader prediction changes (transitions),
 * so the labeller only needs to review around change points.
 */
export function findKillTransitionIndices(
  predictions: readonly (number | null)[],
): number[] {
  const indices: number[] = [];
  let prev: number | null = null;
  for (let i = 0; i < predictions.length; i++) {
    const cur = predictions[i];
    if (cur === null) continue;
    if (prev === null || cur !== prev) {
      indices.push(i);
      prev = cur;
    }
  }
  return indices;
}

/**
 * Fill constant stretches between confirmed kill labels (step-function interpolation).
 * Each keyframe is { index, value }. Frames before the first keyframe keep their existing value.
 */
export function fillKillStretches(
  rows: readonly LabelRow[],
  field: 'blueKills' | 'redKills',
  confirmed: ReadonlyArray<{ index: number; value: number }>,
): LabelRow[] {
  if (confirmed.length === 0) return rows.map((r) => ({ ...r }));
  const sorted = [...confirmed].sort((a, b) => a.index - b.index);
  const out = rows.map((r) => ({ ...r }));

  let ptr = -1;
  for (let i = 0; i < out.length; i++) {
    while (ptr + 1 < sorted.length && sorted[ptr + 1].index <= i) {
      ptr++;
    }
    if (!out[i].hud) {
      out[i][field] = null;
    } else if (ptr >= 0) {
      out[i][field] = sorted[ptr].value;
    }
  }
  return out;
}
