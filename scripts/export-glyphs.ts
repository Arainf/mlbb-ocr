import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cropRectToPixels, createDefaultProfile, normalizeProfile } from '../src/shared/profile.ts';
import {
  GLYPH_HEIGHT,
  GLYPH_WIDTH,
  PLAYER_COUNT,
  type PixelRect,
  type Profile,
  type RgbaImage,
} from '../src/shared/types.ts';
import { compileTemplates, matchGlyph } from '../src/worker/read/match.ts';
import { normalizeGlyph } from '../src/worker/read/normalize.ts';
import { segmentConnectedComponents } from '../src/worker/read/segment.ts';
import { thresholdCrop } from '../src/worker/read/threshold.ts';

function usage(): never {
  console.error(
    'Usage: npm run export-glyphs -- <video.webm> <matchId> [--profile <profile.json>] [--out <dir>] [--fps <n>]',
  );
  process.exit(1);
}

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  let profilePath: string | null = null;
  let outDir = 'glyphs-dataset';
  let fps = 2;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--profile' && argv[i + 1]) {
      profilePath = argv[++i];
    } else if (arg === '--out' && argv[i + 1]) {
      outDir = argv[++i];
    } else if (arg === '--fps' && argv[i + 1]) {
      fps = Math.max(0.2, Number(argv[++i]) || 2);
    } else if (!arg.startsWith('--')) {
      positional.push(arg);
    }
  }

  if (positional.length < 2) usage();
  return {
    videoPath: resolve(positional[0]),
    matchId: positional[1].replace(/[^a-zA-Z0-9_-]/g, '_'),
    profilePath: profilePath ? resolve(profilePath) : null,
    outDir: resolve(outDir),
    fps,
  };
}

function probeVideo(videoPath: string): { width: number; height: number; duration: number } {
  const out = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height:format=duration',
      '-of',
      'json',
      videoPath,
    ],
    { encoding: 'utf8' },
  );
  const parsed = JSON.parse(out) as {
    streams?: Array<{ width?: number; height?: number }>;
    format?: { duration?: string };
  };
  const width = parsed.streams?.[0]?.width ?? 0;
  const height = parsed.streams?.[0]?.height ?? 0;
  const duration = Number(parsed.format?.duration ?? 0);
  if (!width || !height) throw new Error(`Failed to probe ${videoPath}`);
  return { width, height, duration };
}

function extractFrameRgbaAt(
  videoPath: string,
  tSec: number,
  width: number,
  height: number,
): Uint8ClampedArray | null {
  const res = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-ss',
      tSec.toFixed(3),
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-',
    ],
    { maxBuffer: width * height * 4 + 1024 * 1024 },
  );
  if (res.status !== 0 || !res.stdout || res.stdout.length < width * height * 4) return null;
  return new Uint8ClampedArray(res.stdout.buffer, res.stdout.byteOffset, width * height * 4);
}

function sliceCrop(frame: Uint8ClampedArray, frameW: number, rect: PixelRect): RgbaImage {
  const out = new Uint8ClampedArray(rect.w * rect.h * 4);
  for (let y = 0; y < rect.h; y++) {
    const srcOffset = ((rect.y + y) * frameW + rect.x) * 4;
    out.set(frame.subarray(srcOffset, srcOffset + rect.w * 4), y * rect.w * 4);
  }
  return { width: rect.w, height: rect.h, data: out };
}

/** Save a 24x24 grayscale PGM (P5) centered from a 16x24 binary glyph for Colab training. */
function saveGlyphPgm24x24(filePath: string, glyph16x24: Uint8Array): void {
  const dim = 24;
  const padX = Math.floor((dim - GLYPH_WIDTH) / 2);
  const pixels = Buffer.alloc(dim * dim, 0);
  for (let y = 0; y < GLYPH_HEIGHT; y++) {
    for (let x = 0; x < GLYPH_WIDTH; x++) {
      if (glyph16x24[y * GLYPH_WIDTH + x]) {
        pixels[y * dim + (x + padX)] = 255;
      }
    }
  }
  const header = Buffer.from(`P5\n${dim} ${dim}\n255\n`, 'ascii');
  writeFileSync(filePath, Buffer.concat([header, pixels]));
}

function classFolder(label: string | null): string {
  if (label === '/') return 'slash';
  if (label && /^[0-9]$/.test(label)) return label;
  return 'reject';
}

function main(): void {
  const { videoPath, matchId, profilePath, outDir, fps } = parseArgs(process.argv.slice(2));
  const profile: Profile = profilePath
    ? normalizeProfile(JSON.parse(readFileSync(profilePath, 'utf8')) as Partial<Profile>)
    : createDefaultProfile();
  const compiled = compileTemplates(profile.templates);

  for (const folder of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'slash', 'reject']) {
    mkdirSync(resolve(outDir, folder), { recursive: true });
  }

  const { width, height, duration } = probeVideo(videoPath);
  const stepSec = 1 / fps;
  let exported = 0;
  let frameIdx = 0;

  for (let t = 0; t <= duration; t += stepSec, frameIdx++) {
    const frame = extractFrameRgbaAt(videoPath, t, width, height);
    if (!frame) continue;

    for (let p = 0; p < PLAYER_COUNT; p++) {
      for (const kind of ['kda', 'level'] as const) {
        const rect = cropRectToPixels(profile.players[p][kind], width, height);
        const crop = sliceCrop(frame, width, rect);
        const bin = thresholdCrop(crop, profile.playerThresholds[kind]);
        const boxes = segmentConnectedComponents(bin, 4, 0.2);

        boxes.forEach((box, gIdx) => {
          const norm = normalizeGlyph(box.bitmap);
          const m = matchGlyph(norm, compiled);
          const folder =
            m.label && m.confidence >= profile.validation.minConfidenceThreshold
              ? classFolder(m.label)
              : 'reject';
          const name = `${matchId}_f${String(frameIdx).padStart(5, '0')}_p${p}_${kind}_g${gIdx}.pgm`;
          saveGlyphPgm24x24(resolve(outDir, folder, name), norm);
          exported += 1;
        });
      }
    }
  }

  console.log(`Exported ${exported} glyph crops for match "${matchId}" into ${outDir}`);
}

main();
