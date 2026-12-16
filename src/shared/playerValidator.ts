import { DEFAULT_VALIDATION_CONFIG } from './profile.ts';
import {
  PLAYER_COUNT,
  type FieldStatus,
  type KdaValue,
  type PlayerReadResult,
  type TeamCrossCheck,
  type ValidatedPlayerState,
  type ValidationConfig,
} from './types.ts';

interface InternalPlayerState {
  kda: KdaValue | null;
  kdaStatus: FieldStatus;
  kdaLastOkAt: number | null;
  kdaFirstHeldAt: number | null;
  kdaPending: KdaValue | null;
  kdaPendingCount: number;

  level: number | null;
  levelStatus: FieldStatus;
  levelLastOkAt: number | null;
  levelFirstHeldAt: number | null;
  levelPending: number | null;
  levelPendingCount: number;
}

function kdaEquals(a: KdaValue | null, b: KdaValue | null): boolean {
  if (!a || !b) return false;
  return a.k === b.k && a.d === b.d && a.a === b.a;
}

export class PlayerValidator {
  private config: ValidationConfig;
  private states: InternalPlayerState[];
  private pausedAt: number | null = null;

  constructor(config: Partial<ValidationConfig> = {}) {
    this.config = { ...DEFAULT_VALIDATION_CONFIG, ...config };
    this.states = Array.from({ length: PLAYER_COUNT }, createInitialPlayerState);
  }

  updateConfig(config: Partial<ValidationConfig>): void {
    this.config = { ...DEFAULT_VALIDATION_CONFIG, ...config };
  }

  reset(): void {
    this.pausedAt = null;
    this.states = Array.from({ length: PLAYER_COUNT }, createInitialPlayerState);
  }

  update(
    reads: readonly PlayerReadResult[],
    t: number,
    hudVisible: boolean,
    teamKills: { blue: number | null; red: number | null },
  ): {
    players: ValidatedPlayerState[];
    crossChecks: TeamCrossCheck;
  } {
    if (!hudVisible) {
      if (this.pausedAt === null) this.pausedAt = t;
      for (const st of this.states) {
        st.kdaStatus = 'hidden';
        st.levelStatus = 'hidden';
        st.kdaPending = null;
        st.kdaPendingCount = 0;
        st.levelPending = null;
        st.levelPendingCount = 0;
      }
      return {
        players: this.snapshot(t),
        crossChecks: this.evaluateCrossChecks(teamKills),
      };
    }

    if (this.pausedAt !== null) {
      const delta = Math.max(0, t - this.pausedAt);
      for (const st of this.states) {
        if (st.kdaLastOkAt !== null) st.kdaLastOkAt += delta;
        if (st.kdaFirstHeldAt !== null) st.kdaFirstHeldAt += delta;
        if (st.levelLastOkAt !== null) st.levelLastOkAt += delta;
        if (st.levelFirstHeldAt !== null) st.levelFirstHeldAt += delta;
      }
      this.pausedAt = null;
    }

    for (const r of reads) {
      const st = this.states[r.index];
      if (!st) continue;
      if (r.kda) {
        this.applyKda(r.index, st, r.kda.value, r.kda.confidence, t, teamKills);
      }
      if (r.level) {
        this.applyLevel(st, r.level.value, r.level.confidence, t);
      }
    }

    return {
      players: this.snapshot(t),
      crossChecks: this.evaluateCrossChecks(teamKills),
    };
  }

  private applyKda(
    index: number,
    st: InternalPlayerState,
    val: KdaValue | null,
    conf: number,
    t: number,
    teamKills: { blue: number | null; red: number | null },
  ): void {
    if (!val || conf < this.config.minConfidenceThreshold) {
      this.markKdaRefused(st, t);
      return;
    }

    // Rule: K and D never go back
    if (st.kda && (val.k < st.kda.k || val.d < st.kda.d)) {
      this.markKdaRefused(st, t);
      return;
    }

    // Cross-check guard: never accept a KDA that would make team player kills exceed team kills
    // or violate team cross-checks when all 5 teammates are known
    if (!this.wouldPassTeamCrossCheck(index, val, teamKills)) {
      this.markKdaRefused(st, t);
      return;
    }

    if (kdaEquals(st.kda, val)) {
      st.kdaStatus = 'ok';
      st.kdaLastOkAt = t;
      st.kdaFirstHeldAt = null;
      st.kdaPending = null;
      st.kdaPendingCount = 0;
      return;
    }

    if (conf >= this.config.highConfidenceThreshold) {
      this.acceptKda(st, val, t);
      return;
    }

    if (kdaEquals(st.kdaPending, val)) {
      st.kdaPendingCount += 1;
    } else {
      st.kdaPending = val;
      st.kdaPendingCount = 1;
    }

    if (st.kdaPendingCount >= 2) {
      this.acceptKda(st, val, t);
    } else {
      this.markKdaHeld(st, t);
    }
  }

  private wouldPassTeamCrossCheck(
    playerIndex: number,
    candidate: KdaValue,
    teamKills: { blue: number | null; red: number | null },
  ): boolean {
    const isBlue = playerIndex < 5;
    const start = isBlue ? 0 : 5;
    const ownTeamKills = isBlue ? teamKills.blue : teamKills.red;
    const oppTeamKills = isBlue ? teamKills.red : teamKills.blue;

    let knownCount = 0;
    let sumK = 0;
    let sumD = 0;
    for (let i = start; i < start + 5; i++) {
      const kda = i === playerIndex ? candidate : this.states[i].kda;
      if (kda) {
        knownCount += 1;
        sumK += kda.k;
        sumD += kda.d;
      }
    }

    // Even with partial team, sum of player kills can never exceed total team kills
    if (ownTeamKills !== null && sumK > ownTeamKills) {
      return false;
    }
    // When all 5 players are known, sum(K) must equal teamKills and sum(D) >= oppTeamKills
    if (knownCount === 5) {
      if (ownTeamKills !== null && sumK !== ownTeamKills) return false;
      if (oppTeamKills !== null && sumD < oppTeamKills) return false;
    }
    return true;
  }

  private applyLevel(
    st: InternalPlayerState,
    val: number | null,
    conf: number,
    t: number,
  ): void {
    if (
      val === null ||
      !Number.isInteger(val) ||
      val < 1 ||
      val > 15 ||
      conf < this.config.minConfidenceThreshold
    ) {
      this.markLevelRefused(st, t);
      return;
    }

    // Rule: level never goes back
    if (st.level !== null && val < st.level) {
      this.markLevelRefused(st, t);
      return;
    }

    if (st.level === val) {
      st.levelStatus = 'ok';
      st.levelLastOkAt = t;
      st.levelFirstHeldAt = null;
      st.levelPending = null;
      st.levelPendingCount = 0;
      return;
    }

    if (conf >= this.config.highConfidenceThreshold) {
      this.acceptLevel(st, val, t);
      return;
    }

    if (st.levelPending === val) {
      st.levelPendingCount += 1;
    } else {
      st.levelPending = val;
      st.levelPendingCount = 1;
    }

    if (st.levelPendingCount >= 2) {
      this.acceptLevel(st, val, t);
    } else {
      this.markLevelHeld(st, t);
    }
  }

  private acceptKda(st: InternalPlayerState, val: KdaValue, t: number): void {
    st.kda = { ...val };
    st.kdaStatus = 'ok';
    st.kdaLastOkAt = t;
    st.kdaFirstHeldAt = null;
    st.kdaPending = null;
    st.kdaPendingCount = 0;
  }

  private markKdaRefused(st: InternalPlayerState, t: number): void {
    st.kdaPending = null;
    st.kdaPendingCount = 0;
    this.markKdaHeld(st, t);
  }

  private markKdaHeld(st: InternalPlayerState, t: number): void {
    if (st.kdaFirstHeldAt === null) st.kdaFirstHeldAt = st.kdaLastOkAt ?? t;
    const since = st.kdaLastOkAt ?? st.kdaFirstHeldAt;
    st.kdaStatus = t - since > this.config.staleAfterMs ? 'stale' : 'held';
  }

  private acceptLevel(st: InternalPlayerState, val: number, t: number): void {
    st.level = val;
    st.levelStatus = 'ok';
    st.levelLastOkAt = t;
    st.levelFirstHeldAt = null;
    st.levelPending = null;
    st.levelPendingCount = 0;
  }

  private markLevelRefused(st: InternalPlayerState, t: number): void {
    st.levelPending = null;
    st.levelPendingCount = 0;
    this.markLevelHeld(st, t);
  }

  private markLevelHeld(st: InternalPlayerState, t: number): void {
    if (st.levelFirstHeldAt === null) st.levelFirstHeldAt = st.levelLastOkAt ?? t;
    const since = st.levelLastOkAt ?? st.levelFirstHeldAt;
    st.levelStatus = t - since > this.config.staleAfterMs ? 'stale' : 'held';
  }

  evaluateCrossChecks(teamKills: { blue: number | null; red: number | null }): TeamCrossCheck {
    const checkTeam = (start: number, ownKills: number | null, oppKills: number | null) => {
      let allKnown = true;
      let sumK = 0;
      let sumD = 0;
      for (let i = start; i < start + 5; i++) {
        const kda = this.states[i].kda;
        if (!kda) {
          allKnown = false;
        } else {
          sumK += kda.k;
          sumD += kda.d;
        }
      }
      const killsMatch =
        ownKills === null ? true : allKnown ? sumK === ownKills : sumK <= ownKills;
      const deathsValid =
        oppKills === null || !allKnown ? true : sumD >= oppKills;
      return { killsMatch, deathsValid };
    };

    const blue = checkTeam(0, teamKills.blue, teamKills.red);
    const red = checkTeam(5, teamKills.red, teamKills.blue);
    return {
      blueKillsMatch: blue.killsMatch,
      redKillsMatch: red.killsMatch,
      blueDeathsValid: blue.deathsValid,
      redDeathsValid: red.deathsValid,
    };
  }

  private snapshot(t: number): ValidatedPlayerState[] {
    return this.states.map((st, index) => ({
      index,
      team: index < 5 ? 'blue' : 'red',
      kda: st.kda ? { ...st.kda } : null,
      kdaStatus: st.kdaStatus,
      level: st.level,
      levelStatus: st.levelStatus,
      t,
    }));
  }
}

function createInitialPlayerState(): InternalPlayerState {
  return {
    kda: null,
    kdaStatus: 'held',
    kdaLastOkAt: null,
    kdaFirstHeldAt: null,
    kdaPending: null,
    kdaPendingCount: 0,
    level: null,
    levelStatus: 'held',
    levelLastOkAt: null,
    levelFirstHeldAt: null,
    levelPending: null,
    levelPendingCount: 0,
  };
}
