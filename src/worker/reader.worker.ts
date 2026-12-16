/// <reference lib="webworker" />

import { cropRectToPixels, createDefaultProfile, normalizeProfile } from '../shared/profile.ts';
import { RollingFrameStats } from '../shared/stats.ts';
import {
  REGION_NAMES,
  type CropPreviewPayload,
  type FrameTelemetry,
  type PixelRect,
  type Profile,
  type RegionName,
  type RgbaImage,
} from '../shared/types.ts';
import { HudPipeline, type FrameCrops } from './pipeline.ts';

type WorkerInboundMessage =
  | { type: 'init'; profile: Profile; previews?: boolean }
  | { type: 'profile'; profile: Profile }
  | { type: 'setPreviews'; enabled: boolean }
  | { type: 'stream'; readable: ReadableStream<VideoFrame> }
  | { type: 'bitmap'; bitmap: ImageBitmap; t: number }
  | { type: 'reset' }
  | { type: 'stop' };

let profile: Profile = createDefaultProfile();
let pipeline = new HudPipeline(profile);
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

const cropSurfaces: Partial<Record<RegionName, CropSurface>> = {};

function getCropSurface(region: RegionName, w: number, h: number): CropSurface {
  let surface = cropSurfaces[region];
  if (!surface) {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error(`Failed to create 2D context for OffscreenCanvas (${region})`);
    }
    surface = { canvas, ctx };
    cropSurfaces[region] = surface;
  } else if (surface.canvas.width !== w || surface.canvas.height !== h) {
    surface.canvas.width = w;
    surface.canvas.height = h;
  }
  return surface;
}

function cropRegionFromSource(
  source: VideoFrame | ImageBitmap,
  region: RegionName,
  rect: PixelRect,
): RgbaImage {
  const { ctx } = getCropSurface(region, rect.w, rect.h);
  ctx.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
  const imgData = ctx.getImageData(0, 0, rect.w, rect.h);
  return {
    width: imgData.width,
    height: imgData.height,
    data: imgData.data,
  };
}

function processSourceFrame(
  source: VideoFrame | ImageBitmap,
  width: number,
  height: number,
  tMs: number,
): void {
  const start = performance.now();

  const rects: Record<RegionName, PixelRect> = {
    anchor: cropRectToPixels(profile.anchor, width, height),
    timer: cropRectToPixels(profile.fields.timer, width, height),
    blueKills: cropRectToPixels(profile.fields.blueKills, width, height),
    redKills: cropRectToPixels(profile.fields.redKills, width, height),
  };

  // Copy ONLY the HUD crop rectangles (never draw the full frame)
  const crops: FrameCrops = {
    anchor: cropRegionFromSource(source, 'anchor', rects.anchor),
    timer: cropRegionFromSource(source, 'timer', rects.timer),
    blueKills: cropRegionFromSource(source, 'blueKills', rects.blueKills),
    redKills: cropRegionFromSource(source, 'redKills', rects.redKills),
  };

  const result = pipeline.processCrops(crops, tMs);

  const elapsed = performance.now() - start;
  const now = performance.now();
  stats.record(elapsed, now);

  const includePreviews = previewsEnabled && now - lastPreviewSentAt >= 66; // ~15 Hz preview updates
  let previews: Partial<Record<RegionName, CropPreviewPayload>> | undefined;
  const transferables: Transferable[] = [];

  if (includePreviews) {
    lastPreviewSentAt = now;
    previews = {};
    for (const region of REGION_NAMES) {
      const c = crops[region];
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
    hudVisible: result.hudVisible,
    anchorSimilarity: result.anchorSimilarity,
    reads: result.reads,
    validated: result.validated,
    wsUpdates: result.wsUpdates,
    previews,
  };

  self.postMessage({ type: 'telemetry', telemetry }, transferables);
}

/**
 * Consume a ReadableStream<VideoFrame> from MediaStreamTrackProcessor.
 * Uses a latest-frame slot so if processing falls behind, intermediate frames
 * are closed immediately and dropped without leaking GPU/video memory.
 */
async function consumeVideoFrameStream(
  readable: ReadableStream<VideoFrame>,
  token: number,
): Promise<void> {
  const reader = readable.getReader();
  let latestFrame: VideoFrame | null = null;
  let pumping = false;

  const pump = (): void => {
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
          processSourceFrame(frame, width, height, tMs);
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
        // Drop superseded frame to stay real-time
        latestFrame.close();
        droppedFrames += 1;
      }
      latestFrame = value;
      pump();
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
      // Ignore cancel errors on already closed stream
    }
  }
}

self.onmessage = (ev: MessageEvent<WorkerInboundMessage>) => {
  const msg = ev.data;
  switch (msg.type) {
    case 'init': {
      profile = normalizeProfile(msg.profile);
      pipeline = new HudPipeline(profile);
      if (typeof msg.previews === 'boolean') previewsEnabled = msg.previews;
      stats.reset();
      droppedFrames = 0;
      break;
    }
    case 'profile': {
      profile = normalizeProfile(msg.profile);
      pipeline.setProfile(profile);
      break;
    }
    case 'setPreviews': {
      previewsEnabled = msg.enabled;
      break;
    }
    case 'reset': {
      pipeline.reset();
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
        processSourceFrame(msg.bitmap, msg.bitmap.width, msg.bitmap.height, msg.t);
      } finally {
        msg.bitmap.close();
        bitmapBusy = false;
      }
      break;
    }
  }
};
