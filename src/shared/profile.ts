import type { CropRect, FieldName, PixelRect, Profile, ValidationConfig } from './types.ts';

export const PROFILE_STORAGE_KEY = 'mlbb-hud-reader:profile:v1';

export const DEFAULT_VALIDATION_CONFIG: ValidationConfig = {
  highConfidenceThreshold: 0.22,
  minConfidenceThreshold: 0.08,
  staleAfterMs: 5000,
  maxTimerStepSec: 2,
  maxKillJump: 5,
};

/**
 * Default 1920x1080 MLBB scoreboard crop profile.
 * Coordinates are fractional (0..1) and meant to be fine-tuned in /calibrate.
 */
export function createDefaultProfile(): Profile {
  return {
    name: '1080p-default',
    aspect: '16:9',
    fields: {
      timer: { x: 0.478, y: 0.036, w: 0.044, h: 0.028 },
      blueKills: { x: 0.443, y: 0.006, w: 0.032, h: 0.036 },
      redKills: { x: 0.525, y: 0.006, w: 0.032, h: 0.036 },
    },
    anchor: { x: 0.475, y: 0.004, w: 0.05, h: 0.03 },
    anchorRef: null,
    thresholds: {
      timer: { r: 245, g: 245, b: 245, maxDist: 105, minLuma: 150 },
      blueKills: { r: 120, g: 205, b: 255, maxDist: 140, minLuma: 120 },
      redKills: { r: 255, g: 120, b: 120, maxDist: 140, minLuma: 120 },
    },
    templates: [],
    validation: { ...DEFAULT_VALIDATION_CONFIG },
  };
}

export function normalizeProfile(raw: Partial<Profile> | null | undefined): Profile {
  const def = createDefaultProfile();
  if (!raw || typeof raw !== 'object') return def;
  return {
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : def.name,
    aspect: typeof raw.aspect === 'string' && raw.aspect.trim() ? raw.aspect : def.aspect,
    fields: {
      timer: sanitizeRect(raw.fields?.timer, def.fields.timer),
      blueKills: sanitizeRect(raw.fields?.blueKills, def.fields.blueKills),
      redKills: sanitizeRect(raw.fields?.redKills, def.fields.redKills),
    },
    anchor: sanitizeRect(raw.anchor, def.anchor),
    anchorRef: raw.anchorRef ?? null,
    thresholds: {
      timer: { ...def.thresholds.timer, ...(raw.thresholds?.timer ?? {}) },
      blueKills: { ...def.thresholds.blueKills, ...(raw.thresholds?.blueKills ?? {}) },
      redKills: { ...def.thresholds.redKills, ...(raw.thresholds?.redKills ?? {}) },
    },
    templates: Array.isArray(raw.templates) ? raw.templates : [],
    validation: { ...def.validation, ...(raw.validation ?? {}) },
  };
}

function sanitizeRect(rect: Partial<CropRect> | undefined, fallback: CropRect): CropRect {
  if (!rect) return { ...fallback };
  const x = clamp01(Number(rect.x));
  const y = clamp01(Number(rect.y));
  const w = clamp01(Number(rect.w));
  const h = clamp01(Number(rect.h));
  if (!Number.isFinite(x) || !Number.isFinite(y) || w <= 0 || h <= 0) {
    return { ...fallback };
  }
  return {
    x,
    y,
    w: Math.min(w, 1 - x),
    h: Math.min(h, 1 - y),
  };
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export function loadProfileFromStorage(): Profile {
  if (typeof localStorage === 'undefined') return createDefaultProfile();
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return createDefaultProfile();
    return normalizeProfile(JSON.parse(raw) as Partial<Profile>);
  } catch {
    return createDefaultProfile();
  }
}

export function saveProfileToStorage(profile: Profile): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
}

export function cropRectToPixels(rect: CropRect, frameWidth: number, frameHeight: number): PixelRect {
  const x = Math.max(0, Math.min(frameWidth - 1, Math.round(rect.x * frameWidth)));
  const y = Math.max(0, Math.min(frameHeight - 1, Math.round(rect.y * frameHeight)));
  const w = Math.max(1, Math.min(frameWidth - x, Math.round(rect.w * frameWidth)));
  const h = Math.max(1, Math.min(frameHeight - y, Math.round(rect.h * frameHeight)));
  return { x, y, w, h };
}

export function formatSecondsAsTimer(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '--:--';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function parseTimerString(raw: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const mins = Number(m[1]);
  const secs = Number(m[2]);
  if (secs > 59 || mins > 99) return null;
  return mins * 60 + secs;
}

export function formatFieldValue(field: FieldName, value: number | null): string {
  if (value === null) return '—';
  if (field === 'timer') return formatSecondsAsTimer(value);
  return String(value);
}
