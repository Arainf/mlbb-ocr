import { compareAnchor } from '../shared/anchor.ts';
import {
  FIELD_NAMES,
  type FieldName,
  type FieldReadResult,
  type Profile,
  type RgbaImage,
  type ValidatedFieldState,
  type WsFieldMessage,
} from '../shared/types.ts';
import { HudValidator } from '../shared/validator.ts';
import { TemplateFieldReader } from './read/reader.ts';

export interface FrameCrops {
  anchor: RgbaImage;
  timer: RgbaImage;
  blueKills: RgbaImage;
  redKills: RgbaImage;
}

export interface PipelineFrameResult {
  hudVisible: boolean;
  anchorSimilarity: number;
  reads: Record<FieldName, FieldReadResult>;
  validated: Record<FieldName, ValidatedFieldState>;
  wsUpdates: WsFieldMessage[];
}

/**
 * Pure frame-processing pipeline shared by the browser Web Worker,
 * browser test harness, and Node CLI harness.
 */
export class HudPipeline {
  private profile: Profile;
  private reader: TemplateFieldReader;
  private validator: HudValidator;

  constructor(profile: Profile) {
    this.profile = profile;
    this.reader = new TemplateFieldReader(profile.templates);
    this.validator = new HudValidator(profile.validation);
  }

  setProfile(profile: Profile): void {
    this.profile = profile;
    this.reader.setTemplates(profile.templates);
    this.validator.updateConfig(profile.validation);
  }

  reset(): void {
    this.reader.resetCache();
    this.validator.reset();
  }

  processCrops(crops: FrameCrops, t: number): PipelineFrameResult {
    let hudVisible = true;
    let anchorSimilarity = 1;

    if (this.profile.anchorRef) {
      const check = compareAnchor(crops.anchor, this.profile.anchorRef);
      hudVisible = check.visible;
      anchorSimilarity = check.similarity;
    }

    const reads = {} as Record<FieldName, FieldReadResult>;

    if (!hudVisible) {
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
      const { validated, wsUpdates } = this.validator.update({}, t, false);
      return { hudVisible, anchorSimilarity, reads, validated, wsUpdates };
    }

    for (const field of FIELD_NAMES) {
      reads[field] = this.reader.readField(
        field,
        crops[field],
        this.profile.thresholds[field],
      );
    }

    const { validated, wsUpdates } = this.validator.update(reads, t, true);
    return { hudVisible, anchorSimilarity, reads, validated, wsUpdates };
  }
}
