import { compareAnchor } from '../shared/anchor.ts';
import {
  FIELD_NAMES,
  FIELD_READ_RATES_HZ,
  type FieldName,
  type FieldReadResult,
  type Profile,
  type RgbaImage,
  type ValidatedFieldState,
  type WsFieldMessage,
} from '../shared/types.ts';
import { HudValidator } from '../shared/validator.ts';
import { TemplateFieldReader } from './read/reader.ts';

export type FrameCrops = { anchor: RgbaImage } & Partial<Record<FieldName, RgbaImage>>;

export interface PipelineFrameResult {
  hudVisible: boolean;
  anchorSimilarity: number;
  reads: Record<FieldName, FieldReadResult>;
  validated: Record<FieldName, ValidatedFieldState>;
  wsUpdates: WsFieldMessage[];
}

export interface ProcessOptions {
  /** When true, reads every provided field regardless of per-field rate limits (used in offline harness). */
  ignoreSchedule?: boolean;
}

/**
 * Pure frame-processing pipeline shared by the browser Web Worker,
 * browser test harness, and Node CLI harness.
 */
export class HudPipeline {
  private profile: Profile;
  private reader: TemplateFieldReader;
  private validator: HudValidator;
  private lastScheduledAt: Partial<Record<FieldName, number>> = {};
  private lastReads: Record<FieldName, FieldReadResult>;

  constructor(profile: Profile) {
    this.profile = profile;
    this.reader = new TemplateFieldReader(profile.templates);
    this.validator = new HudValidator(profile.validation);
    this.lastReads = createEmptyReads();
  }

  setProfile(profile: Profile): void {
    this.profile = profile;
    this.reader.setTemplates(profile.templates);
    this.validator.updateConfig(profile.validation);
  }

  reset(): void {
    this.reader.resetCache();
    this.validator.reset();
    this.lastScheduledAt = {};
    this.lastReads = createEmptyReads();
  }

  /**
   * Returns the subset of fields due to be read at timestamp `tMs`
   * according to FIELD_READ_RATES_HZ (kills 10/s, gold & timer 4/s, turrets & lords 1/s).
   */
  getScheduledFields(tMs: number): Set<FieldName> {
    const due = new Set<FieldName>();
    for (const field of FIELD_NAMES) {
      const minIntervalMs = 1000 / FIELD_READ_RATES_HZ[field];
      const last = this.lastScheduledAt[field];
      if (last === undefined || tMs - last >= minIntervalMs - 0.5) {
        due.add(field);
      }
    }
    return due;
  }

  processCrops(
    crops: FrameCrops,
    t: number,
    options: ProcessOptions = {},
  ): PipelineFrameResult {
    let hudVisible = true;
    let anchorSimilarity = 1;

    if (this.profile.anchorRef) {
      const check = compareAnchor(crops.anchor, this.profile.anchorRef);
      hudVisible = check.visible;
      anchorSimilarity = check.similarity;
    }

    if (!hudVisible) {
      const reads = createEmptyReads();
      const { validated, wsUpdates } = this.validator.update({}, t, false);
      return { hudVisible, anchorSimilarity, reads, validated, wsUpdates };
    }

    const scheduled = options.ignoreSchedule
      ? new Set<FieldName>(FIELD_NAMES)
      : this.getScheduledFields(t);

    const activeReads: Partial<Record<FieldName, FieldReadResult>> = {};
    for (const field of FIELD_NAMES) {
      const crop = crops[field];
      if (scheduled.has(field) && crop) {
        const read = this.reader.readField(field, crop, this.profile.thresholds[field]);
        this.lastScheduledAt[field] = t;
        this.lastReads[field] = read;
        activeReads[field] = read;
      } else {
        scheduled.delete(field);
      }
    }

    const { validated, wsUpdates } = this.validator.update(activeReads, t, true, scheduled);
    return {
      hudVisible,
      anchorSimilarity,
      reads: { ...this.lastReads },
      validated,
      wsUpdates,
    };
  }
}

function createEmptyReads(): Record<FieldName, FieldReadResult> {
  const reads = {} as Record<FieldName, FieldReadResult>;
  for (const field of FIELD_NAMES) {
    reads[field] = {
      field,
      raw: '',
      value: null,
      confidence: 0,
      ms: 0,
      skipped: true,
    };
  }
  return reads;
}
