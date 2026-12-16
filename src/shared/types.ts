export type FieldName =
  | 'timer'
  | 'blueKills'
  | 'redKills'
  | 'blueGold'
  | 'redGold'
  | 'blueTurrets'
  | 'redTurrets'
  | 'blueLords'
  | 'redLords';

export const FIELD_NAMES: readonly FieldName[] = [
  'timer',
  'blueKills',
  'redKills',
  'blueGold',
  'redGold',
  'blueTurrets',
  'redTurrets',
  'blueLords',
  'redLords',
] as const;

export type RegionName = FieldName | 'anchor';

export const REGION_NAMES: readonly RegionName[] = [
  'timer',
  'blueKills',
  'redKills',
  'blueGold',
  'redGold',
  'blueTurrets',
  'redTurrets',
  'blueLords',
  'redLords',
  'anchor',
] as const;

export const PLAYER_COUNT = 10;

/** Target read rates (Hz) per field from Phase 6 spec. */
export const FIELD_READ_RATES_HZ: Record<FieldName, number> = {
  timer: 4,
  blueKills: 10,
  redKills: 10,
  blueGold: 4,
  redGold: 4,
  blueTurrets: 1,
  redTurrets: 1,
  blueLords: 1,
  redLords: 1,
};

/** Fractional rectangle (0..1 of frame width/height). */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Integer pixel rectangle within a specific frame resolution. */
export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlayerCropPair {
  kda: CropRect;
  level: CropRect;
}

export interface ColorThreshold {
  r: number;
  g: number;
  b: number;
  maxDist: number;
  minLuma: number;
}

export interface AnchorReference {
  width: number;
  height: number;
  /** Row-major grayscale values 0..255. */
  gray: number[];
  /** Minimum similarity score (0..1) required to consider HUD visible. */
  minSimilarity: number;
}

export type GlyphLabel =
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | ':'
  | 'k'
  | '.'
  | '/';

export const GLYPH_LABELS: readonly GlyphLabel[] = [
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  ':',
  'k',
  '.',
  '/',
] as const;

export const GLYPH_WIDTH = 16;
export const GLYPH_HEIGHT = 24;

export interface GlyphTemplate {
  id: string;
  label: GlyphLabel;
  width: number;
  height: number;
  /** Row-major '0'/'1' binary string of length width * height (384 for 16x24). */
  bits: string;
}

export interface ValidationConfig {
  highConfidenceThreshold: number;
  minConfidenceThreshold: number;
  staleAfterMs: number;
  maxTimerStepSec: number;
  maxKillJump: number;
  goldIsEarned: boolean;
  maxTurrets: number;
  maxLords: number;
}

export interface AnchorTransform {
  scale: number;
  /** Fractional offset X relative to frame width. */
  offsetX: number;
  /** Fractional offset Y relative to frame height. */
  offsetY: number;
  similarity: number;
}

export type AnchorLockState = 'disabled' | 'searching' | 'locked' | 'recalibrating';

export interface Profile {
  name: string;
  aspect: string;
  fields: Record<FieldName, CropRect>;
  anchor: CropRect;
  anchorRef: AnchorReference | null;
  thresholds: Record<FieldName, ColorThreshold>;
  /** 10 players: 0..4 = Blue team, 5..9 = Red team. */
  players: PlayerCropPair[];
  playerThresholds: {
    kda: ColorThreshold;
    level: ColorThreshold;
  };
  templates: GlyphTemplate[];
  /** Optional model filename associated with this profile (e.g. glyphs-1080p.onnx). */
  modelName?: string;
  /** Separate test set folder for this profile (e.g. labels/test/1080p-default). */
  testSetDir?: string;
  validation: ValidationConfig;
}

export interface ProfileStore {
  activeProfileName: string;
  profiles: Profile[];
}

export interface FieldReadResult {
  field: FieldName;
  raw: string;
  value: number | null;
  confidence: number;
  ms: number;
  skipped: boolean;
}

export interface KdaValue {
  k: number;
  d: number;
  a: number;
}

export interface PlayerReadResult {
  index: number;
  kda?: {
    raw: string;
    value: KdaValue | null;
    confidence: number;
    ms: number;
    skipped: boolean;
  };
  level?: {
    raw: string;
    value: number | null;
    confidence: number;
    ms: number;
    skipped: boolean;
  };
}

export type FieldStatus = 'ok' | 'held' | 'stale' | 'hidden';

export interface ValidatedFieldState {
  field: FieldName;
  value: number | null;
  status: FieldStatus;
  t: number;
  confidence: number;
  raw: string;
}

export interface ValidatedPlayerState {
  index: number;
  team: 'blue' | 'red';
  kda: KdaValue | null;
  kdaStatus: FieldStatus;
  level: number | null;
  levelStatus: FieldStatus;
  t: number;
}

export interface TeamCrossCheck {
  blueKillsMatch: boolean;
  redKillsMatch: boolean;
  blueDeathsValid: boolean;
  redDeathsValid: boolean;
}

export interface WsFieldMessage {
  field: FieldName;
  value: number | null;
  status: FieldStatus;
  t: number;
}

export interface CropPreviewPayload {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface FrameTelemetry {
  fps: number;
  width: number;
  height: number;
  medianMs: number;
  p99Ms: number;
  droppedFrames: number;
  hudVisible: boolean;
  anchorSimilarity: number;
  anchorLockState: AnchorLockState;
  anchorTransform: AnchorTransform;
  onnxLoaded: boolean;
  reads: Record<FieldName, FieldReadResult>;
  validated: Record<FieldName, ValidatedFieldState>;
  players: ValidatedPlayerState[];
  crossChecks: TeamCrossCheck;
  wsUpdates: WsFieldMessage[];
  previews?: Partial<Record<RegionName, CropPreviewPayload>>;
}

export interface LabelRow {
  t: number;
  timer: number | null;
  blueKills: number | null;
  redKills: number | null;
  blueGold?: number | null;
  redGold?: number | null;
  blueTurrets?: number | null;
  redTurrets?: number | null;
  blueLords?: number | null;
  redLords?: number | null;
  hud: boolean;
}

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}
