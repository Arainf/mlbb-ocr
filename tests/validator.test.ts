import { describe, expect, it } from 'vitest';
import type { FieldName, FieldReadResult } from '../src/shared/types.ts';
import { HudValidator } from '../src/shared/validator.ts';

function read(
  field: FieldName,
  value: number | null,
  confidence = 0.3,
): FieldReadResult {
  return {
    field,
    raw: value === null ? '' : String(value),
    value,
    confidence,
    ms: 1,
    skipped: false,
  };
}

describe('HudValidator rules', () => {
  it('accepts a high-confidence read immediately when it passes all rules', () => {
    const v = new HudValidator({ highConfidenceThreshold: 0.22, minConfidenceThreshold: 0.08 });
    const res = v.update({ timer: read('timer', 10, 0.3), blueKills: read('blueKills', 0, 0.3) }, 1000, true);
    expect(res.validated.timer.value).toBe(10);
    expect(res.validated.timer.status).toBe('ok');
    expect(res.validated.blueKills.value).toBe(0);
    expect(res.validated.blueKills.status).toBe('ok');
  });

  it('requires 2 consecutive agreeing reads for normal (non-high) confidence', () => {
    const v = new HudValidator({ highConfidenceThreshold: 0.25, minConfidenceThreshold: 0.08 });
    // Seed initial value 5
    v.update({ blueKills: read('blueKills', 5, 0.3) }, 1000, true);

    // 1st medium-confidence read of 6 -> held at 5
    const r1 = v.update({ blueKills: read('blueKills', 6, 0.15) }, 1100, true);
    expect(r1.validated.blueKills.value).toBe(5);
    expect(r1.validated.blueKills.status).toBe('held');

    // 2nd agreeing read of 6 -> accepted!
    const r2 = v.update({ blueKills: read('blueKills', 6, 0.15) }, 1200, true);
    expect(r2.validated.blueKills.value).toBe(6);
    expect(r2.validated.blueKills.status).toBe('ok');
  });

  it('never allows timer or team kills to go backwards', () => {
    const v = new HudValidator();
    v.update(
      {
        timer: read('timer', 120, 0.4),
        blueKills: read('blueKills', 8, 0.4),
        redKills: read('redKills', 5, 0.4),
      },
      1000,
      true,
    );

    const r = v.update(
      {
        timer: read('timer', 119, 0.4),
        blueKills: read('blueKills', 7, 0.4),
        redKills: read('redKills', 4, 0.4),
      },
      2000,
      true,
    );

    expect(r.validated.timer.value).toBe(120);
    expect(r.validated.timer.status).toBe('held');
    expect(r.validated.blueKills.value).toBe(8);
    expect(r.validated.blueKills.status).toBe('held');
    expect(r.validated.redKills.value).toBe(5);
    expect(r.validated.redKills.status).toBe('held');
  });

  it('requires a second agreeing read when timer jumps more than 2 s ahead', () => {
    const v = new HudValidator({ maxTimerStepSec: 2, highConfidenceThreshold: 0.2 });
    v.update({ timer: read('timer', 60, 0.4) }, 1000, true);

    // Jump of +5 s even with high confidence -> held on first read
    const r1 = v.update({ timer: read('timer', 65, 0.4) }, 2000, true);
    expect(r1.validated.timer.value).toBe(60);
    expect(r1.validated.timer.status).toBe('held');

    // Second agreeing read of 65 -> accepted
    const r2 = v.update({ timer: read('timer', 65, 0.4) }, 2100, true);
    expect(r2.validated.timer.value).toBe(65);
    expect(r2.validated.timer.status).toBe('ok');
  });

  it('holds team kills when jumping by more than 5 in one read', () => {
    const v = new HudValidator({ maxKillJump: 5 });
    v.update({ redKills: read('redKills', 3, 0.4) }, 1000, true);

    const r1 = v.update({ redKills: read('redKills', 10, 0.4) }, 1100, true);
    expect(r1.validated.redKills.value).toBe(3);
    expect(r1.validated.redKills.status).toBe('held');

    // Even a second read of 10 (+7 jump) stays held under the >5 jump rule
    const r2 = v.update({ redKills: read('redKills', 10, 0.4) }, 1200, true);
    expect(r2.validated.redKills.value).toBe(3);
    expect(r2.validated.redKills.status).toBe('held');
  });

  it('marks a field stale after being held for more than 5 s and recovers on a good read', () => {
    const v = new HudValidator({ staleAfterMs: 5000 });
    v.update({ blueKills: read('blueKills', 4, 0.4) }, 1000, true);

    // Covered for 4 s -> still held
    const r4s = v.update({ blueKills: read('blueKills', null, 0) }, 5000, true);
    expect(r4s.validated.blueKills.value).toBe(4);
    expect(r4s.validated.blueKills.status).toBe('held');

    // Covered for 6 s (> 5 s) -> stale
    const r6s = v.update({ blueKills: read('blueKills', null, 0) }, 7000, true);
    expect(r6s.validated.blueKills.value).toBe(4);
    expect(r6s.validated.blueKills.status).toBe('stale');

    // Recovers when uncovered
    const rec = v.update({ blueKills: read('blueKills', 5, 0.4) }, 7500, true);
    expect(rec.validated.blueKills.value).toBe(5);
    expect(rec.validated.blueKills.status).toBe('ok');
  });

  it('pauses all fields when HUD is hidden and does not falsely expire stale timer', () => {
    const v = new HudValidator({ staleAfterMs: 5000 });
    v.update({ timer: read('timer', 30, 0.4) }, 1000, true);

    // HUD hidden for 10 seconds (e.g. death / shop / loading)
    const hidden = v.update({}, 2000, false);
    expect(hidden.validated.timer.status).toBe('hidden');

    // HUD returns at 12000ms with one transient bad read -> should be held, NOT immediately stale
    const resumed = v.update({ timer: read('timer', null, 0) }, 12000, true);
    expect(resumed.validated.timer.status).toBe('held');
    expect(resumed.validated.timer.value).toBe(30);
  });

  it('emits WS updates only when value or status changes', () => {
    const v = new HudValidator();
    const r1 = v.update(
      {
        timer: read('timer', 10, 0.4),
        blueKills: read('blueKills', 1, 0.4),
        redKills: read('redKills', 0, 0.4),
      },
      1000,
      true,
    );
    expect(r1.wsUpdates.length).toBe(9);

    // Identical values and status -> 0 WS updates
    const r2 = v.update(
      {
        timer: read('timer', 10, 0.4),
        blueKills: read('blueKills', 1, 0.4),
        redKills: read('redKills', 0, 0.4),
      },
      1100,
      true,
    );
    expect(r2.wsUpdates.length).toBe(0);

    // Only timer changes -> exactly 1 WS update
    const r3 = v.update(
      {
        timer: read('timer', 11, 0.4),
        blueKills: read('blueKills', 1, 0.4),
        redKills: read('redKills', 0, 0.4),
      },
      2000,
      true,
    );
    expect(r3.wsUpdates).toEqual([{ field: 'timer', value: 11, status: 'ok', t: 2000 }]);
  });

  it('enforces upper bounds and monotonic rules for turrets and lords', () => {
    const v = new HudValidator({ maxTurrets: 9, maxLords: 10 });
    v.update(
      {
        blueTurrets: read('blueTurrets', 3, 0.4),
        redLords: read('redLords', 1, 0.4),
      },
      1000,
      true,
    );

    // Out-of-bounds values refused
    const oob = v.update(
      {
        blueTurrets: read('blueTurrets', 12, 0.4),
        redLords: read('redLords', 15, 0.4),
      },
      2000,
      true,
    );
    expect(oob.validated.blueTurrets.value).toBe(3);
    expect(oob.validated.blueTurrets.status).toBe('held');
    expect(oob.validated.redLords.value).toBe(1);
    expect(oob.validated.redLords.status).toBe('held');

    // Backwards values refused
    const back = v.update(
      {
        blueTurrets: read('blueTurrets', 2, 0.4),
        redLords: read('redLords', 0, 0.4),
      },
      3000,
      true,
    );
    expect(back.validated.blueTurrets.value).toBe(3);
    expect(back.validated.redLords.value).toBe(1);
  });

  it('enforces gold monotonicity only when goldIsEarned is true', () => {
    const earned = new HudValidator({ goldIsEarned: true });
    earned.update({ blueGold: read('blueGold', 15000, 0.4) }, 1000, true);
    const earnedDrop = earned.update({ blueGold: read('blueGold', 14200, 0.4) }, 1500, true);
    expect(earnedDrop.validated.blueGold.value).toBe(15000);
    expect(earnedDrop.validated.blueGold.status).toBe('held');

    const current = new HudValidator({ goldIsEarned: false });
    current.update({ blueGold: read('blueGold', 15000, 0.4) }, 1000, true);
    const currentDrop = current.update({ blueGold: read('blueGold', 14200, 0.4) }, 1500, true);
    expect(currentDrop.validated.blueGold.value).toBe(14200);
    expect(currentDrop.validated.blueGold.status).toBe('ok');
  });

  it('preserves state of unscheduled fields without marking them refused', () => {
    const v = new HudValidator();
    v.update(
      {
        blueKills: read('blueKills', 4, 0.4),
        blueTurrets: read('blueTurrets', 2, 0.4),
      },
      1000,
      true,
      new Set<FieldName>(['blueKills', 'blueTurrets']),
    );

    // Next frame 100ms later: only blueKills is scheduled, blueTurrets is not
    const next = v.update(
      { blueKills: read('blueKills', 5, 0.4) },
      1100,
      true,
      new Set<FieldName>(['blueKills']),
    );
    expect(next.validated.blueKills.value).toBe(5);
    expect(next.validated.blueTurrets.value).toBe(2);
    expect(next.validated.blueTurrets.status).toBe('ok');
  });
});
