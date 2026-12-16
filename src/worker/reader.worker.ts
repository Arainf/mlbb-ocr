/// <reference lib="webworker" />

import {
  AnchorLockManager,
  applyAnchorTransform,
  getAnchorSearchRoi,
} from '../shared/anchorLocator.ts';
import { PlayerValidator } from '../shared/playerValidator.ts';
import { cropRectToPixels, createDefaultProfile, normalizeProfile } from '../shared/profile.ts';
import { RollingFrameStats } from '../shared/stats.ts';
import {
  FIELD_NAMES,
  PLAYER_COUNT,
  REGION_NAMES,
  type CropPreviewPayload,
  type FrameTelemetry,
  type PixelRect,
  type Profile,
  type RegionName,
  type RgbaImage,
} from '../shared/types.ts';
import { HudPipeline, type FrameCrops } from './pipeline.ts';
import { OnnxGlyphClassifier } from './read/onnxClassifier.ts';
import { PlayerFieldReader, type PlayerCropInput } from './read/playerReader.ts';

type WorkerInboundMessage =
  | { type: 'init'; profile: Profile; previews?: boolean }
  | { type: 'profile'; profile: Profile }
  | { type: 'setPreviews'; enabled: boolean }
  | { type: 'loadOnnx'; buffer: ArrayBuffer }
  | { type: 'stream'; readable: ReadableStream<VideoFrame> }
  | { type: 'bitmap'; bitmap: ImageBitmap; t: number }
  | { type: 'reset' }
  | { type: 'stop' };

let profile: Profile = createDefaultProfile();
let pipeline = new HudPipeline(profile);
let playerReader = new PlayerFieldReader(profile.templates);
let playerValidator = new PlayerValidator(profile.validation);
const anchorLock = new AnchorLockManager(3000, 2);
const onnx = new OnnxGlyphClassifier();
const stats = new RollingFrameStats(300);

let previewsEnabled = true;
let lastPreviewSentAt = 0;
let droppedFrames = 0;
let activeStreamToken = 0;
let bitmapBusy = false;

interface CropSurface {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
}

const cropSurfaces = new Map<string, CropSurface>();

function getCropSurface(key: string, w: number, h: number): CropSurface {
  let surface = cropSurfaces.get(key);
  if (!surface) {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error(`Failed to create 2D context for OffscreenCanvas (${key})`);
    }
    surface = { canvas, ctx };
    cropSurfaces.set(key, surface);
  } else if (surface.canvas.width !== w || surface.canvas.height !== h) {
    surface.canvas.width = w;
    surface.canvas.height = h;
  }
  return surface;
}

function cropRegionFromSource(
  source: VideoFrame | ImageBitmap,
  key: string,
  rect: PixelRect,
): RgbaImage {
  const { ctx } = getCropSurface(key, rect.w, rect.h);
  ctx.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
  const imgData = ctx.getImageData(0, 0, rect.w, rect.h);
  return {
    width: imgData.width,
    height: imgData.height,
    data: imgData.data,
  };
}

async function processSourceFrame(
  source: VideoFrame | ImageBitmap,
  width: number,
  height: number,
  tMs: number,
): Promise<void> {
  const start = performance.now();
  const now = start;
  const includePreviews = previewsEnabled && now - lastPreviewSentAt >= 66;

  // Phase 8: Multi-scale anchor lock at session start & recalibration on drift
  const baseAnchorPx = cropRectToPixels(profile.anchor, width, height);
  if (profile.anchorRef && anchorLock.needsSearchRoi()) {
    const searchRoiPx = getAnchorSearchRoi(baseAnchorPx, width, height);
    const roiImg = cropRegionFromSource(source, 'anchor_search', searchRoiPx);
    anchorLock.tryLock(roiImg, searchRoiPx, baseAnchorPx, profile.anchorRef, width, height, tMs);
  }

  const transform = anchorLock.currentTransform;
  const lockedAnchorRect = applyAnchorTransform(profile.anchor, profile.anchor, transform);
  const anchorPx = cropRectToPixels(lockedAnchorRect, width, height);
  const anchorCrop = cropRegionFromSource(source, 'anchor', anchorPx);

  // If searching/recalibrating and not yet locked, pause all fields
  let forceHidden = false;
  if (profile.anchorRef) {
    if (anchorLock.lockState !== 'locked') {
      forceHidden = true;
    } else {
      const recheck = anchorLock.recheckLocked(anchorCrop, profile.anchorRef, tMs);
      if (recheck.recalibrating) {
        forceHidden = true;
      }
    }
  }

  const scheduled = pipeline.getScheduledFields(tMs);
  const crops: FrameCrops = {
    anchor: anchorCrop,
  };

  if (!forceHidden) {
    for (const field of FIELD_NAMES) {
      if (scheduled.has(field) || includePreviews) {
        const transformed = applyAnchorTransform(profile.fields[field], profile.anchor, transform);
        const rect = cropRectToPixels(transformed, width, height);
        crops[field] = cropRegionFromSource(source, field, rect);
      }
    }
  }

  // If forceHidden (searching/recalibrating), pass a blank anchor crop so pipeline pauses all fields
  const pipelineCrops = forceHidden
    ? { anchor: { width: 1, height: 1, data: new Uint8ClampedArray(4) } }
    : crops;
  const result = pipeline.processCrops(pipelineCrops, tMs);

  // Phase 7: crop only the 2 scheduled KDA players per frame (+ levels at 1/s)
  const playerInputs: PlayerCropInput[] = [];
  if (result.hudVisible && !forceHidden) {
    const { kdaPlayers, readLevels } = playerReader.nextSchedule(tMs);
    const kdaSet = new Set<number>(kdaPlayers);
    for (let i = 0; i < PLAYER_COUNT; i++) {
      const wantKda = kdaSet.has(i);
      const wantLevel = readLevels;
      if (!wantKda && !wantLevel) continue;
      const inp: PlayerCropInput = { index: i };
      if (wantKda) {
        const transformed = applyAnchorTransform(profile.players[i].kda, profile.anchor, transform);
        inp.kda = cropRegionFromSource(source, `p${i}_kda`, cropRectToPixels(transformed, width, height));
      }
      if (wantLevel) {
        const transformed = applyAnchorTransform(profile.players[i].level, profile.anchor, transform);
        inp.level = cropRegionFromSource(source, `p${i}_lvl`, cropRectToPixels(transformed, width, height));
      }
      playerInputs.push(inp);
    }
  }

  const playerReads =
    result.hudVisible && !forceHidden
      ? onnx.isLoaded
        ? await playerReader.readWithOptionalOnnx(playerInputs, profile.playerThresholds, onnx)
        : playerReader.readSync(playerInputs, profile.playerThresholds)
      : [];

  const playerState = playerValidator.update(playerReads, tMs, result.hudVisible && !forceHidden, {
    blue: result.validated.blueKills.value,
    red: result.validated.redKills.value,
  });

  const elapsed = performance.now() - start;
  stats.record(elapsed, performance.now());

  let previews: Partial<Record<RegionName, CropPreviewPayload>> | undefined;
  const transferables: Transferable[] = [];

  if (includePreviews) {
    lastPreviewSentAt = now;
    previews = {};
    for (const region of REGION_NAMES) {
      const c = region === 'anchor' ? crops.anchor : crops[region];
      if (!c) continue;
      const copy = new Uint8ClampedArray(c.data);
      previews[region] = { width: c.width, height: c.height, rgba: copy };
      transferables.push(copy.buffer);
    }
  }

  const telemetry: FrameTelemetry = {
    fps: stats.fps,
    width,
    height,
    medianMs: stats.medianMs,
    p99Ms: stats.p99Ms,
    droppedFrames,
    hudVisible: result.hudVisible && !forceHidden,
    anchorSimilarity: result.anchorSimilarity,
    anchorLockState: anchorLock.lockState,
    anchorTransform: anchorLock.currentTransform,
    onnxLoaded: onnx.isLoaded,
    reads: result.reads,
    validated: result.validated,
    players: playerState.players,
    crossChecks: playerState.crossChecks,
    wsUpdates: result.wsUpdates,
    previews,
  };

  self.postMessage({ type: 'telemetry', telemetry }, transferables);
}

async function consumeVideoFrameStream(
  readable: ReadableStream<VideoFrame>,
  token: number,
): Promise<void> {
  const reader = readable.getReader();
  let latestFrame: VideoFrame | null = null;
  let pumping = false;

  const pump = async (): Promise<void> => {
    if (pumping) return;
    pumping = true;
    try {
      while (latestFrame !== null && token === activeStreamToken) {
        const frame = latestFrame;
        latestFrame = null;
        try {
          const width = frame.displayWidth || frame.codedWidth;
          const height = frame.displayHeight || frame.codedHeight;
          const tMs = typeof frame.timestamp === 'number' ? frame.timestamp / 1000 : performance.now();
          await processSourceFrame(frame, width, height, tMs);
        } finally {
          frame.close();
        }
      }
    } finally {
      pumping = false;
    }
  };

  try {
    while (token === activeStreamToken) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;

      if (token !== activeStreamToken) {
        value.close();
        break;
      }

      if (latestFrame !== null) {
        latestFrame.close();
        droppedFrames += 1;
      }
      latestFrame = value;
      void pump();
    }
  } catch (err) {
    if (token === activeStreamToken) {
      self.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    if (latestFrame !== null) {
      latestFrame.close();
      latestFrame = null;
    }
    try {
      await reader.cancel();
    } catch {
      // Ignore cancel errors
    }
  }
}

self.onmessage = async (ev: MessageEvent<WorkerInboundMessage>) => {
  const msg = ev.data;
  switch (msg.type) {
    case 'init': {
      profile = normalizeProfile(msg.profile);
      pipeline = new HudPipeline(profile);
      playerReader = new PlayerFieldReader(profile.templates);
      playerValidator = new PlayerValidator(profile.validation);
      anchorLock.reset(Boolean(profile.anchorRef));
      if (typeof msg.previews === 'boolean') previewsEnabled = msg.previews;
      stats.reset();
      droppedFrames = 0;
      break;
    }
    case 'profile': {
      profile = normalizeProfile(msg.profile);
      pipeline.setProfile(profile);
      playerReader.setTemplates(profile.templates);
      playerValidator.updateConfig(profile.validation);
      anchorLock.reset(Boolean(profile.anchorRef));
      break;
    }
    case 'setPreviews': {
      previewsEnabled = msg.enabled;
      break;
    }
    case 'loadOnnx': {
      try {
        await onnx.load(msg.buffer);
        self.postMessage({ type: 'onnxStatus', loaded: true, message: 'Loaded glyphs.onnx (WASM)' });
      } catch (err) {
        self.postMessage({
          type: 'onnxStatus',
          loaded: false,
          message: `ONNX load failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      break;
    }
    case 'reset': {
      pipeline.reset();
      playerReader.reset();
      playerValidator.reset();
      anchorLock.reset(Boolean(profile.anchorRef));
      stats.reset();
      droppedFrames = 0;
      break;
    }
    case 'stop': {
      activeStreamToken += 1;
      break;
    }
    case 'stream': {
      activeStreamToken += 1;
      const token = activeStreamToken;
      anchorLock.reset(Boolean(profile.anchorRef));
      stats.reset();
      droppedFrames = 0;
      void consumeVideoFrameStream(msg.readable, token);
      break;
    }
    case 'bitmap': {
      if (bitmapBusy) {
        msg.bitmap.close();
        droppedFrames += 1;
        return;
      }
      bitmapBusy = true;
      try {
        await processSourceFrame(msg.bitmap, msg.bitmap.width, msg.bitmap.height, msg.t);
      } finally {
        msg.bitmap.close();
        bitmapBusy = false;
      }
      break;
    }
  }
};
