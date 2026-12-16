import type { LabelRow } from './types.ts';

function optInt(v: unknown): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
  return null;
}

export function serializeLabelsJsonl(rows: readonly LabelRow[]): string {
  return (
    rows
      .slice()
      .sort((a, b) => a.t - b.t)
      .map((r) => JSON.stringify(r))
      .join('\n') + (rows.length ? '\n' : '')
  );
}

export function parseLabelsJsonl(text: string): LabelRow[] {
  const rows: LabelRow[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const obj = JSON.parse(line) as Partial<LabelRow>;
    if (typeof obj.t !== 'number' || !Number.isFinite(obj.t)) continue;
    const row: LabelRow = {
      t: Number(obj.t.toFixed(3)),
      timer: typeof obj.timer === 'number' ? Math.round(obj.timer) : null,
      blueKills: typeof obj.blueKills === 'number' ? Math.round(obj.blueKills) : null,
      redKills: typeof obj.redKills === 'number' ? Math.round(obj.redKills) : null,
      hud: Boolean(obj.hud),
    };
    const blueGold = optInt(obj.blueGold);
    const redGold = optInt(obj.redGold);
    const blueTurrets = optInt(obj.blueTurrets);
    const redTurrets = optInt(obj.redTurrets);
    const blueLords = optInt(obj.blueLords);
    const redLords = optInt(obj.redLords);
    if (blueGold !== undefined) row.blueGold = blueGold;
    if (redGold !== undefined) row.redGold = redGold;
    if (blueTurrets !== undefined) row.blueTurrets = blueTurrets;
    if (redTurrets !== undefined) row.redTurrets = redTurrets;
    if (blueLords !== undefined) row.blueLords = blueLords;
    if (redLords !== undefined) row.redLords = redLords;
    rows.push(row);
  }
  rows.sort((a, b) => a.t - b.t);
  return rows;
}

export interface AutoTimerResult {
  rows: LabelRow[];
  /** Indices of rows where the reader's prediction disagrees with the clock-derived timer. */
  flaggedIndices: number[];
}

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

export function fillKillStretches(
  rows: readonly LabelRow[],
  field: 'blueKills' | 'redKills' | 'blueTurrets' | 'redTurrets' | 'blueLords' | 'redLords',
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
