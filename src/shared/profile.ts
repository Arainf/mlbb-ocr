import {
  FIELD_NAMES,
  PLAYER_COUNT,
  type ColorThreshold,
  type CropRect,
  type FieldName,
  type KdaValue,
  type PixelRect,
  type PlayerCropPair,
  type Profile,
  type ValidationConfig,
} from './types.ts';

export const PROFILE_STORAGE_KEY = 'mlbb-hud-reader:profile:v1';

export const DEFAULT_VALIDATION_CONFIG: ValidationConfig = {
  highConfidenceThreshold: 0.22,
  minConfidenceThreshold: 0.08,
  staleAfterMs: 5000,
  maxTimerStepSec: 2,
  maxKillJump: 5,
  goldIsEarned: true,
  maxTurrets: 9,
  maxLords: 10,
};

function createDefaultPlayers(): PlayerCropPair[] {
  const players: PlayerCropPair[] = [];
  // 0..4 Blue team (left side scoreboard/HUD rows), 5..9 Red team (right side)
  for (let i = 0; i < PLAYER_COUNT; i++) {
    const isBlue = i < 5;
    const row = i % 5;
    const y = 0.24 + row * 0.095;
    players.push({
      kda: { x: isBlue ? 0.27 : 0.65, y, w: 0.065, h: 0.028 },
      level: { x: isBlue ? 0.14 : 0.83, y, w: 0.022, h: 0.024 },
    });
  }
  return players;
}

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
      blueGold: { x: 0.378, y: 0.008, w: 0.048, h: 0.028 },
      redGold: { x: 0.574, y: 0.008, w: 0.048, h: 0.028 },
      blueTurrets: { x: 0.344, y: 0.008, w: 0.024, h: 0.028 },
      redTurrets: { x: 0.632, y: 0.008, w: 0.024, h: 0.028 },
      blueLords: { x: 0.312, y: 0.008, w: 0.024, h: 0.028 },
      redLords: { x: 0.664, y: 0.008, w: 0.024, h: 0.028 },
    },
    anchor: { x: 0.475, y: 0.004, w: 0.05, h: 0.03 },
    anchorRef: null,
    thresholds: {
      timer: { r: 245, g: 245, b: 245, maxDist: 105, minLuma: 150 },
      blueKills: { r: 120, g: 205, b: 255, maxDist: 140, minLuma: 120 },
      redKills: { r: 255, g: 120, b: 120, maxDist: 140, minLuma: 120 },
      blueGold: { r: 248, g: 215, b: 120, maxDist: 130, minLuma: 130 },
      redGold: { r: 248, g: 215, b: 120, maxDist: 130, minLuma: 130 },
      blueTurrets: { r: 240, g: 240, b: 240, maxDist: 115, minLuma: 140 },
      redTurrets: { r: 240, g: 240, b: 240, maxDist: 115, minLuma: 140 },
      blueLords: { r: 240, g: 240, b: 240, maxDist: 115, minLuma: 140 },
      redLords: { r: 240, g: 240, b: 240, maxDist: 115, minLuma: 140 },
    },
    players: createDefaultPlayers(),
    playerThresholds: {
      kda: { r: 240, g: 240, b: 240, maxDist: 115, minLuma: 135 },
      level: { r: 245, g: 245, b: 245, maxDist: 115, minLuma: 140 },
    },
    templates: [],
    validation: { ...DEFAULT_VALIDATION_CONFIG },
  };
}

export function normalizeProfile(raw: Partial<Profile> | null | undefined): Profile {
  const def = createDefaultProfile();
  if (!raw || typeof raw !== 'object') return def;

  const fields = {} as Record<FieldName, CropRect>;
  const thresholds = {} as Record<FieldName, ColorThreshold>;
  for (const field of FIELD_NAMES) {
    fields[field] = sanitizeRect(raw.fields?.[field], def.fields[field]);
    thresholds[field] = { ...def.thresholds[field], ...(raw.thresholds?.[field] ?? {}) };
  }

  const players: PlayerCropPair[] = [];
  for (let i = 0; i < PLAYER_COUNT; i++) {
    const src = Array.isArray(raw.players) ? raw.players[i] : undefined;
    players.push({
      kda: sanitizeRect(src?.kda, def.players[i].kda),
      level: sanitizeRect(src?.level, def.players[i].level),
    });
  }

  return {
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : def.name,
    aspect: typeof raw.aspect === 'string' && raw.aspect.trim() ? raw.aspect : def.aspect,
    fields,
    anchor: sanitizeRect(raw.anchor, def.anchor),
    anchorRef: raw.anchorRef ?? null,
    thresholds,
    players,
    playerThresholds: {
      kda: { ...def.playerThresholds.kda, ...(raw.playerThresholds?.kda ?? {}) },
      level: { ...def.playerThresholds.level, ...(raw.playerThresholds?.level ?? {}) },
    },
    templates: Array.isArray(raw.templates) ? raw.templates : [],
    modelName: typeof raw.modelName === 'string' && raw.modelName.trim() ? raw.modelName : undefined,
    testSetDir:
      typeof raw.testSetDir === 'string' && raw.testSetDir.trim()
        ? raw.testSetDir
        : `labels/test/${typeof raw.name === 'string' && raw.name.trim() ? raw.name : def.name}`,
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

export const PROFILE_STORE_KEY = 'mlbb-hud-reader:profiles:v2';

export function detectAspectLabel(width: number, height: number): string {
  if (!width || !height) return '16:9';
  const ratio = width / height;
  const known: Array<[string, number]> = [
    ['16:9', 16 / 9],
    ['16:10', 16 / 10],
    ['19.5:9', 19.5 / 9],
    ['20:9', 20 / 9],
    ['21:9', 21 / 9],
    ['4:3', 4 / 3],
  ];
  for (const [label, target] of known) {
    if (Math.abs(ratio - target) < 0.04) return label;
  }
  return `${ratio.toFixed(2)}:1`;
}

export function groupProfilesByAspect(profiles: readonly Profile[]): Map<string, Profile[]> {
  const map = new Map<string, Profile[]>();
  for (const p of profiles) {
    const aspect = p.aspect || '16:9';
    const list = map.get(aspect) ?? [];
    list.push(p);
    map.set(aspect, list);
  }
  return map;
}

export function selectProfileForAspect(
  profiles: readonly Profile[],
  width: number,
  height: number,
  fallbackName?: string,
): Profile {
  const aspect = detectAspectLabel(width, height);
  const matching = profiles.find((p) => p.aspect === aspect);
  if (matching) return matching;
  if (fallbackName) {
    const byName = profiles.find((p) => p.name === fallbackName);
    if (byName) return byName;
  }
  return profiles[0] ?? createDefaultProfile();
}

export function loadProfileStore(): { activeProfileName: string; profiles: Profile[] } {
  if (typeof localStorage === 'undefined') {
    const def = createDefaultProfile();
    return { activeProfileName: def.name, profiles: [def] };
  }
  try {
    const raw = localStorage.getItem(PROFILE_STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { activeProfileName?: string; profiles?: Partial<Profile>[] };
      const profiles = Array.isArray(parsed.profiles) && parsed.profiles.length > 0
        ? parsed.profiles.map((p) => normalizeProfile(p))
        : [createDefaultProfile()];
      const activeProfileName =
        parsed.activeProfileName && profiles.some((p) => p.name === parsed.activeProfileName)
          ? parsed.activeProfileName
          : profiles[0].name;
      return { activeProfileName, profiles };
    }
  } catch {
    // Fallback to v1 single profile
  }
  const single = loadProfileFromStorage();
  return { activeProfileName: single.name, profiles: [single] };
}

export function saveProfileStore(store: { activeProfileName: string; profiles: Profile[] }): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(PROFILE_STORE_KEY, JSON.stringify(store));
  const active =
    store.profiles.find((p) => p.name === store.activeProfileName) ?? store.profiles[0];
  if (active) {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(active));
  }
}

export function upsertProfileInStore(
  store: { activeProfileName: string; profiles: Profile[] },
  profile: Profile,
): { activeProfileName: string; profiles: Profile[] } {
  const normalized = normalizeProfile(profile);
  const idx = store.profiles.findIndex((p) => p.name === normalized.name);
  const next = [...store.profiles];
  if (idx >= 0) {
    next[idx] = normalized;
  } else {
    next.push(normalized);
  }
  return { activeProfileName: normalized.name, profiles: next };
}

export function deleteProfileFromStore(
  store: { activeProfileName: string; profiles: Profile[] },
  name: string,
): { activeProfileName: string; profiles: Profile[] } {
  const remaining = store.profiles.filter((p) => p.name !== name);
  const profiles = remaining.length > 0 ? remaining : [createDefaultProfile()];
  const activeProfileName = profiles.some((p) => p.name === store.activeProfileName)
    ? store.activeProfileName
    : profiles[0].name;
  return { activeProfileName, profiles };
}

export function loadProfileFromStorage(): Profile {
  if (typeof localStorage === 'undefined') return createDefaultProfile();
  try {
    const v2 = localStorage.getItem(PROFILE_STORE_KEY);
    if (v2) {
      const parsed = JSON.parse(v2) as { activeProfileName?: string; profiles?: Partial<Profile>[] };
      if (Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
        const match =
          parsed.profiles.find((p) => p.name === parsed.activeProfileName) ?? parsed.profiles[0];
        return normalizeProfile(match);
      }
    }
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return createDefaultProfile();
    return normalizeProfile(JSON.parse(raw) as Partial<Profile>);
  } catch {
    return createDefaultProfile();
  }
}

export function saveProfileToStorage(profile: Profile): void {
  if (typeof localStorage === 'undefined') return;
  const store = loadProfileStore();
  saveProfileStore(upsertProfileInStore(store, profile));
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

export function parseGoldString(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  const kMatch = /^(\d{1,3})(?:\.(\d{1,2}))?k$/.exec(s);
  if (kMatch) {
    const whole = Number(kMatch[1]);
    const fracStr = kMatch[2] ?? '';
    const frac = fracStr ? Number(fracStr) / Math.pow(10, fracStr.length) : 0;
    return Math.round((whole + frac) * 1000);
  }
  const intMatch = /^(\d{1,6})$/.exec(s);
  if (intMatch) {
    return Number(intMatch[1]);
  }
  return null;
}

export function formatGoldValue(gold: number | null): string {
  if (gold === null || !Number.isFinite(gold) || gold < 0) return '—';
  if (gold >= 1000) {
    return `${(gold / 1000).toFixed(1)}k`;
  }
  return String(Math.round(gold));
}

/**
 * Parse KDA strictly by splitting on '/' into exactly three non-negative integers.
 * Never parses KDA as a single number.
 */
export function parseKdaString(raw: string): KdaValue | null {
  const parts = raw.trim().split('/');
  if (parts.length !== 3) return null;
  if (!parts.every((p) => /^\d{1,2}$/.test(p))) return null;
  return {
    k: Number(parts[0]),
    d: Number(parts[1]),
    a: Number(parts[2]),
  };
}

export function formatKdaValue(kda: KdaValue | null): string {
  if (!kda) return '—';
  return `${kda.k}/${kda.d}/${kda.a}`;
}

export function parseLevelString(raw: string): number | null {
  const s = raw.trim();
  if (!/^\d{1,2}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= 15 ? n : null;
}

export function formatFieldValue(field: FieldName, value: number | null): string {
  if (value === null) return '—';
  if (field === 'timer') return formatSecondsAsTimer(value);
  if (field === 'blueGold' || field === 'redGold') return formatGoldValue(value);
  return String(value);
}
