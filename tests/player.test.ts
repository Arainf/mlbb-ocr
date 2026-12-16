import { describe, expect, it } from 'vitest';
import { PlayerValidator } from '../src/shared/playerValidator.ts';
import { parseKdaString, parseLevelString } from '../src/shared/profile.ts';
import type { PlayerReadResult } from '../src/shared/types.ts';
import { packGlyphBatch24x24, softmaxMargin } from '../src/worker/read/onnxClassifier.ts';
import { PlayerFieldReader } from '../src/worker/read/playerReader.ts';

function kdaRead(index: number, raw: string, confidence = 0.35): PlayerReadResult {
  return {
    index,
    kda: { raw, value: parseKdaString(raw), confidence, ms: 0.5, skipped: false },
  };
}

function lvlRead(index: number, level: number, confidence = 0.35): PlayerReadResult {
  return {
    index,
    level: { raw: String(level), value: level, confidence, ms: 0.3, skipped: false },
  };
}

describe('Phase 7 KDA/level parsing, validation, cross-checks, and ONNX helpers', () => {
  it('parses KDA strictly by splitting on / into 3 integers and refuses malformed strings', () => {
    expect(parseKdaString('3/1/7')).toEqual({ k: 3, d: 1, a: 7 });
    expect(parseKdaString('12/0/14')).toEqual({ k: 12, d: 0, a: 14 });
    // Never parse KDA as one number or missing/extra slashes
    expect(parseKdaString('317')).toBeNull();
    expect(parseKdaString('3/1')).toBeNull();
    expect(parseKdaString('3/1/7/2')).toBeNull();
    expect(parseKdaString('3//7')).toBeNull();
    expect(parseKdaString('')).toBeNull();
  });

  it('validates level bounds (1..15) and monotonicity', () => {
    expect(parseLevelString('1')).toBe(1);
    expect(parseLevelString('15')).toBe(15);
    expect(parseLevelString('0')).toBeNull();
    expect(parseLevelString('16')).toBeNull();

    const pv = new PlayerValidator();
    pv.update([lvlRead(0, 6)], 1000, true, { blue: 5, red: 5 });
    // Level cannot go backwards
    const back = pv.update([lvlRead(0, 5)], 2000, true, { blue: 5, red: 5 });
    expect(back.players[0].level).toBe(6);
    expect(back.players[0].levelStatus).toBe('held');
  });

  it('enforces K and D never go back and team cross-checks (sum K === teamKills, sum D >= oppKills)', () => {
    const pv = new PlayerValidator();

    // Seed all 5 blue players summing to 10 kills, 8 deaths (teamKills: blue=10, red=8)
    const initReads = [
      kdaRead(0, '3/2/1'),
      kdaRead(1, '2/1/4'),
      kdaRead(2, '4/2/2'),
      kdaRead(3, '1/2/5'),
      kdaRead(4, '0/1/6'),
    ];
    const r1 = pv.update(initReads, 1000, true, { blue: 10, red: 8 });
    expect(r1.crossChecks.blueKillsMatch).toBe(true);
    expect(r1.crossChecks.blueDeathsValid).toBe(true);

    // K going backwards -> refused
    const rBack = pv.update([kdaRead(0, '2/2/1')], 2000, true, { blue: 10, red: 8 });
    expect(rBack.players[0].kda).toEqual({ k: 3, d: 2, a: 1 });
    expect(rBack.players[0].kdaStatus).toBe('held');

    // Player 0 claiming 5 kills while blue team kills is still 10 (sum would be 12 > 10) -> refused!
    const rOver = pv.update([kdaRead(0, '5/2/1')], 2500, true, { blue: 10, red: 8 });
    expect(rOver.players[0].kda).toEqual({ k: 3, d: 2, a: 1 });
    expect(rOver.players[0].kdaStatus).toBe('held');
  });

  it('schedules KDA round-robin 2 players per frame and levels at 1/s', () => {
    const pr = new PlayerFieldReader([]);
    const s0 = pr.nextSchedule(0);
    const s1 = pr.nextSchedule(100);
    const s2 = pr.nextSchedule(200);
    const s3 = pr.nextSchedule(300);
    const s4 = pr.nextSchedule(400);
    const s5 = pr.nextSchedule(1000);

    expect(s0.kdaPlayers).toEqual([0, 1]);
    expect(s0.readLevels).toBe(true);
    expect(s1.kdaPlayers).toEqual([2, 3]);
    expect(s1.readLevels).toBe(false);
    expect(s2.kdaPlayers).toEqual([4, 5]);
    expect(s3.kdaPlayers).toEqual([6, 7]);
    expect(s4.kdaPlayers).toEqual([8, 9]);
    expect(s5.kdaPlayers).toEqual([0, 1]);
    expect(s5.readLevels).toBe(true);
  });

  it('computes ONNX softmax margin (top1 - top2) and packs 16x24 glyphs into 24x24 batch', () => {
    const logits = new Float32Array([0, 0, 5, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    const res = softmaxMargin(logits, 0, 12);
    expect(res.bestIdx).toBe(2);
    expect(res.margin).toBeCloseTo(res.top1 - res.top2, 5);
    expect(res.margin).toBeGreaterThan(0.8);

    const g = new Uint8Array(16 * 24).fill(1);
    const packed = packGlyphBatch24x24([g, g]);
    expect(packed.length).toBe(2 * 24 * 24);
    // Left padding (x=0..3) is 0, centered glyph (x=4..19) is 1
    expect(packed[0]).toBe(0);
    expect(packed[4]).toBe(1);
  });
});
