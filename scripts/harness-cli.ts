import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HarnessEvaluator } from '../src/shared/harnessEval.ts';
import { parseLabelsJsonl } from '../src/shared/labels.ts';
import { cropRectToPixels, createDefaultProfile, normalizeProfile } from '../src/shared/profile.ts';
import {
  FIELD_NAMES,
  type FieldName,
  type PixelRect,
  type Profile,
  type RgbaImage,
} from '../src/shared/types.ts';
import { HudPipeline, type FrameCrops } from '../src/worker/pipeline.ts';

function usage(): never {
  console.error(
    'Usage: npm run harness -- <video.webm> <labels.jsonl> [--profile <profile.json>] [--out <dir>]',
  );
  process.exit(1);
}

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  let profilePath: string | null = null;
  let outDir = 'harness-output';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--profile' && argv[i + 1]) {
      profilePath = argv[++i];
    } else if (arg === '--out' && argv[i + 1]) {
      outDir = argv[++i];
    } else if (!arg.startsWith('--')) {
      positional.push(arg);
    }
  }

  if (positional.length < 2) usage();
  return {
    videoPath: resolve(positional[0]),
    labelsPath: resolve(positional[1]),
    profilePath: profilePath ? resolve(profilePath) : null,
    outDir: resolve(outDir),
  };
}

function probeVideoDimensions(videoPath: string): { width: number; height: number } {
  const out = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=s=x:p=0',
      videoPath,
    ],
    { encoding: 'utf8' },
  ).trim();
  const [wStr, hStr] = out.split('x');
  const width = Number(wStr);
  const height = Number(hStr);
  if (!width || !height) {
    throw new Error(`Could not probe video dimensions from ${videoPath} (got "${out}")`);
  }
  return { width, height };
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
  if (res.status !== 0 || !res.stdout || res.stdout.length < width * height * 4) {
    return null;
  }
  return new Uint8ClampedArray(res.stdout.buffer, res.stdout.byteOffset, width * height * 4);
}

function sliceCrop(
  frame: Uint8ClampedArray,
  frameW: number,
  rect: PixelRect,
): RgbaImage {
  const out = new Uint8ClampedArray(rect.w * rect.h * 4);
  for (let y = 0; y < rect.h; y++) {
    const srcOffset = ((rect.y + y) * frameW + rect.x) * 4;
    const dstOffset = y * rect.w * 4;
    out.set(frame.subarray(srcOffset, srcOffset + rect.w * 4), dstOffset);
  }
  return { width: rect.w, height: rect.h, data: out };
}

function saveCropPpm(filePath: string, img: RgbaImage): void {
  const header = Buffer.from(`P6\n${img.width} ${img.height}\n255\n`, 'ascii');
  const rgb = Buffer.alloc(img.width * img.height * 3);
  for (let i = 0, p = 0, q = 0; i < img.width * img.height; i++, p += 4, q += 3) {
    rgb[q] = img.data[p];
    rgb[q + 1] = img.data[p + 1];
    rgb[q + 2] = img.data[p + 2];
  }
  writeFileSync(filePath, Buffer.concat([header, rgb]));
}

function main(): void {
  const { videoPath, labelsPath, profilePath, outDir } = parseArgs(process.argv.slice(2));
  const profile: Profile = profilePath
    ? normalizeProfile(JSON.parse(readFileSync(profilePath, 'utf8')) as Partial<Profile>)
    : createDefaultProfile();

  const labels = parseLabelsJsonl(readFileSync(labelsPath, 'utf8'));
  if (labels.length === 0) {
    console.error(`No label rows found in ${labelsPath}`);
    process.exit(1);
  }

  const { width, height } = probeVideoDimensions(videoPath);
  const rects = {
    anchor: cropRectToPixels(profile.anchor, width, height),
    timer: cropRectToPixels(profile.fields.timer, width, height),
    blueKills: cropRectToPixels(profile.fields.blueKills, width, height),
    redKills: cropRectToPixels(profile.fields.redKills, width, height),
  };

  const pipeline = new HudPipeline(profile);
  const evaluator = new HarnessEvaluator();
  let wrongIdx = 0;

  for (const row of labels) {
    const frame = extractFrameRgbaAt(videoPath, row.t, width, height);
    if (!frame) continue;

    const t0 = performance.now();
    const crops: FrameCrops = {
      anchor: sliceCrop(frame, width, rects.anchor),
      timer: sliceCrop(frame, width, rects.timer),
      blueKills: sliceCrop(frame, width, rects.blueKills),
      redKills: sliceCrop(frame, width, rects.redKills),
    };
    const res = pipeline.processCrops(crops, row.t * 1000);
    const elapsed = performance.now() - t0;

    evaluator.recordFrame(row, res.validated, elapsed, (field: FieldName) => {
      mkdirSync(outDir, { recursive: true });
      const file = resolve(outDir, `wrong_${++wrongIdx}_${field}_${row.t.toFixed(2)}s.ppm`);
      saveCropPpm(file, crops[field]);
      return file;
    });
  }

  const report = evaluator.buildReport();
  console.log('\n=== MLBB HUD Reader Harness Report ===');
  console.log(`Video:    ${videoPath} (${width}x${height})`);
  console.log(`Labels:   ${labelsPath} (${report.framesEvaluated} frames evaluated)`);
  console.log(`Profile:  ${profile.name} (${profile.templates.length} templates)`);
  console.log(`Latency:  median=${report.medianMs.toFixed(2)} ms, p99=${report.p99Ms.toFixed(2)} ms`);
  console.log(
    `Overall:  accepted=${report.overall.acceptedReads}, wrong=${report.overall.wrongButAccepted} (${(report.overall.wrongButAcceptedRate * 100).toFixed(3)}%), refused=${(report.overall.refusedRate * 100).toFixed(2)}%`,
  );
  if (!report.overall.hasStatisticalPower) {
    console.log(
      `WARNING:  ${report.overall.acceptedReads} accepted reads < 3,000 minimum needed to support < 1 in 1,000 claim.`,
    );
  }
  console.log('\nPer-field breakdown:');
  for (const field of FIELD_NAMES) {
    const s = report.byField[field];
    console.log(
      `  ${field.padEnd(10)} total=${String(s.totalLabelledReads).padStart(5)} accepted=${String(s.acceptedReads).padStart(5)} wrong=${String(s.wrongButAccepted).padStart(3)} (${(s.wrongButAcceptedRate * 100).toFixed(3)}%) refused=${(s.refusedRate * 100).toFixed(2)}%`,
    );
  }
  if (report.wrongCases.length > 0) {
    console.log(`\nWrong-but-accepted cases (crops saved in ${outDir}):`);
    for (const c of report.wrongCases) {
      console.log(
        `  t=${c.t.toFixed(2)}s field=${c.field} expected=${c.expected} actual=${c.actual} conf=${c.confidence.toFixed(3)} crop=${c.cropDataUrl ?? ''}`,
      );
    }
  }
}

main();
