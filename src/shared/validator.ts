import { DEFAULT_VALIDATION_CONFIG } from './profile.ts';
import {
  FIELD_NAMES,
  type FieldName,
  type FieldReadResult,
  type FieldStatus,
  type ValidatedFieldState,
  type ValidationConfig,
  type WsFieldMessage,
} from './types.ts';

interface InternalFieldState {
  value: number | null;
  status: FieldStatus;
  lastOkAt: number | null;
  firstHeldAt: number | null;
  pendingValue: number | null;
  pendingCount: number;
  lastEmittedValue: number | null | undefined;
  lastEmittedStatus: FieldStatus | undefined;
  lastConfidence: number;
  lastRaw: string;
}

export class HudValidator {
  private config: ValidationConfig;
  private states: Record<FieldName, InternalFieldState>;
  private pausedAt: number | null = null;

  constructor(config: Partial<ValidationConfig> = {}) {
    this.config = { ...DEFAULT_VALIDATION_CONFIG, ...config };
    this.states = createInitialStates();
  }

  updateConfig(config: Partial<ValidationConfig>): void {
    this.config = { ...DEFAULT_VALIDATION_CONFIG, ...config };
  }

  reset(): void {
    this.pausedAt = null;
    this.states = createInitialStates();
  }

  /**
   * Process one frame's raw reads (or pause all fields when hudVisible is false).
   * If `scheduledFields` is provided, fields not in the set keep their last state
   * without being treated as refused reads.
   */
  update(
    reads: Partial<Record<FieldName, FieldReadResult>>,
    t: number,
    hudVisible: boolean,
    scheduledFields?: ReadonlySet<FieldName>,
  ): {
    validated: Record<FieldName, ValidatedFieldState>;
    wsUpdates: WsFieldMessage[];
  } {
    const validated = {} as Record<FieldName, ValidatedFieldState>;
    const wsUpdates: WsFieldMessage[] = [];

    if (!hudVisible) {
      if (this.pausedAt === null) {
        this.pausedAt = t;
      }
      for (const field of FIELD_NAMES) {
        const st = this.states[field];
        st.status = 'hidden';
        st.pendingValue = null;
        st.pendingCount = 0;

        validated[field] = {
          field,
          value: st.value,
          status: 'hidden',
          t,
          confidence: 0,
          raw: '',
        };
        this.collectChange(field, st, t, wsUpdates);
      }
      return { validated, wsUpdates };
    }

    // Shift timestamps when resuming from HUD hidden so fields don't falsely turn stale
    if (this.pausedAt !== null) {
      const pausedDelta = Math.max(0, t - this.pausedAt);
      for (const field of FIELD_NAMES) {
        const st = this.states[field];
        if (st.lastOkAt !== null) st.lastOkAt += pausedDelta;
        if (st.firstHeldAt !== null) st.firstHeldAt += pausedDelta;
      }
      this.pausedAt = null;
    }

    for (const field of FIELD_NAMES) {
      const st = this.states[field];
      const isScheduled = !scheduledFields || scheduledFields.has(field);

      if (isScheduled) {
        const read = reads[field];
        this.applyFieldRead(field, st, read, t);
        st.lastConfidence = read?.confidence ?? 0;
        st.lastRaw = read?.raw ?? '';
      }

      validated[field] = {
        field,
        value: st.value,
        status: st.status,
        t,
        confidence: st.lastConfidence,
        raw: st.lastRaw,
      };
      this.collectChange(field, st, t, wsUpdates);
    }

    return { validated, wsUpdates };
  }

  private applyFieldRead(
    field: FieldName,
    st: InternalFieldState,
    read: FieldReadResult | undefined,
    t: number,
  ): void {
    const val = read?.value ?? null;
    const conf = read?.confidence ?? 0;

    if (
      val === null ||
      !Number.isInteger(val) ||
      val < 0 ||
      conf < this.config.minConfidenceThreshold
    ) {
      this.markRefused(st, t);
      return;
    }

    // Upper bounds for turrets and lords
    if (
      (field === 'blueTurrets' || field === 'redTurrets') &&
      val > this.config.maxTurrets
    ) {
      this.markRefused(st, t);
      return;
    }
    if (
      (field === 'blueLords' || field === 'redLords') &&
      val > this.config.maxLords
    ) {
      this.markRefused(st, t);
      return;
    }

    // Monotonic ("never goes back") rule:
    // Always enforced for timer, kills, turrets, lords.
    // For gold, only enforced if config.goldIsEarned is true.
    const isGold = field === 'blueGold' || field === 'redGold';
    const enforceMonotonic = !isGold || this.config.goldIsEarned;
    if (enforceMonotonic && st.value !== null && val < st.value) {
      this.markRefused(st, t);
      return;
    }

    // Single-read jump guards
    if (
      (field === 'blueKills' || field === 'redKills') &&
      st.value !== null &&
      val - st.value > this.config.maxKillJump
    ) {
      this.markRefused(st, t);
      return;
    }
    if (
      (field === 'blueTurrets' || field === 'redTurrets') &&
      st.value !== null &&
      val - st.value > 3
    ) {
      this.markRefused(st, t);
      return;
    }
    if (
      (field === 'blueLords' || field === 'redLords') &&
      st.value !== null &&
      val - st.value > 2
    ) {
      this.markRefused(st, t);
      return;
    }

    // Confirming the existing accepted value
    if (st.value !== null && val === st.value) {
      st.status = 'ok';
      st.lastOkAt = t;
      st.firstHeldAt = null;
      st.pendingValue = null;
      st.pendingCount = 0;
      return;
    }

    // New candidate value
    const needsTwoReads =
      field === 'timer' &&
      st.value !== null &&
      val - st.value > this.config.maxTimerStepSec;

    if (!needsTwoReads && conf >= this.config.highConfidenceThreshold) {
      this.acceptValue(st, val, t);
      return;
    }

    if (st.pendingValue === val) {
      st.pendingCount += 1;
    } else {
      st.pendingValue = val;
      st.pendingCount = 1;
    }

    if (st.pendingCount >= 2) {
      this.acceptValue(st, val, t);
      return;
    }

    this.markHeldOnly(st, t);
  }

  private acceptValue(st: InternalFieldState, val: number, t: number): void {
    st.value = val;
    st.status = 'ok';
    st.lastOkAt = t;
    st.firstHeldAt = null;
    st.pendingValue = null;
    st.pendingCount = 0;
  }

  private markRefused(st: InternalFieldState, t: number): void {
    st.pendingValue = null;
    st.pendingCount = 0;
    this.markHeldOnly(st, t);
  }

  private markHeldOnly(st: InternalFieldState, t: number): void {
    if (st.firstHeldAt === null) {
      st.firstHeldAt = st.lastOkAt ?? t;
    }
    const heldSince = st.lastOkAt ?? st.firstHeldAt;
    if (t - heldSince > this.config.staleAfterMs) {
      st.status = 'stale';
    } else {
      st.status = 'held';
    }
  }

  private collectChange(
    field: FieldName,
    st: InternalFieldState,
    t: number,
    wsUpdates: WsFieldMessage[],
  ): void {
    if (st.value !== st.lastEmittedValue || st.status !== st.lastEmittedStatus) {
      st.lastEmittedValue = st.value;
      st.lastEmittedStatus = st.status;
      wsUpdates.push({
        field,
        value: st.value,
        status: st.status,
        t,
      });
    }
  }
}

function createInitialFieldState(): InternalFieldState {
  return {
    value: null,
    status: 'held',
    lastOkAt: null,
    firstHeldAt: null,
    pendingValue: null,
    pendingCount: 0,
    lastEmittedValue: undefined,
    lastEmittedStatus: undefined,
    lastConfidence: 0,
    lastRaw: '',
  };
}

function createInitialStates(): Record<FieldName, InternalFieldState> {
  const map = {} as Record<FieldName, InternalFieldState>;
  for (const field of FIELD_NAMES) {
    map[field] = createInitialFieldState();
  }
  return map;
}
