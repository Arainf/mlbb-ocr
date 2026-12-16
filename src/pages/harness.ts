import { HarnessEvaluator, type HarnessReport } from '../shared/harnessEval.ts';
import {
  autoLabelTimer,
  fillKillStretches,
  findKillTransitionIndices,
  parseLabelsJsonl,
  serializeLabelsJsonl,
} from '../shared/labels.ts';
import {
  cropRectToPixels,
  formatFieldValue,
  formatGoldValue,
  formatSecondsAsTimer,
  loadProfileFromStorage,
  normalizeProfile,
  parseGoldString,
  parseTimerString,
} from '../shared/profile.ts';
import {
  FIELD_NAMES,
  type FieldName,
  type LabelRow,
  type Profile,
  type RegionName,
  type RgbaImage,
} from '../shared/types.ts';
import { HudPipeline, type FrameCrops } from '../worker/pipeline.ts';

const STEP_SEC = 0.5;

const app = document.getElementById('app')!;
app.innerHTML = `
  <div class="tabs">
    <button id="tab-label" class="active">1. Labelling Tool</button>
    <button id="tab-run">2. Test Harness</button>
  </div>

  <section class="panel">
    <div class="row">
      <label class="btn" style="display:inline-flex; align-items:center;">
        Load .webm Recording
        <input id="h-video" type="file" accept="video/*,.webm" style="display:none;" />
      </label>
      <label class="btn" style="display:inline-flex; align-items:center;">
        Load Labels (.jsonl)
        <input id="h-labels" type="file" accept=".jsonl,.json,.txt" style="display:none;" />
      </label>
      <label class="btn" style="display:inline-flex; align-items:center;">
        Load Profile (.json)
        <input id="h-profile" type="file" accept=".json" style="display:none;" />
      </label>
      <span id="h-info" class="muted">Using saved profile from localStorage.</span>
    </div>
  </section>

  <!-- LABELLING VIEW -->
  <div id="view-label">
    <section class="panel">
      <div class="row" style="justify-content: space-between; margin-bottom: 10px;">
        <div class="row">
          <input id="match-id" type="text" value="match01" placeholder="matchId" style="width:140px;" />
          <button id="btn-init-labels" class="primary" disabled>Scan &amp; Pre-fill (0.5s steps)</button>
          <button id="btn-auto-timer" disabled>Auto-label Timer from Current</button>
          <button id="btn-auto-kills" disabled>Auto-label Kills (Transitions)</button>
          <button id="btn-export-jsonl" disabled>Export labels/&lt;matchId&gt;.jsonl</button>
        </div>
        <div class="row">
          <button id="btn-step-prev" disabled>◀ Prev</button>
          <span id="lbl-cursor" class="badge">0 / 0</span>
          <button id="btn-step-next" disabled>Next ▶</button>
        </div>
      </div>

      <div class="grid-2">
        <div>
          <canvas id="lbl-canvas" class="preview-canvas" width="640" height="360" style="width:100%; height:auto;"></canvas>
        </div>
        <div>
          <h3>Frame Label (<span id="lbl-time">0.00s</span>)</h3>
          <p class="muted" style="font-size:12px; margin-top:0;">
            Press <span class="kbd">Enter</span> to accept &amp; step next. Edit any field to override.
          </p>
          <div style="display:grid; gap:8px; max-width:360px;">
            <label class="row" style="justify-content:space-between;">
              <span>HUD Visible</span>
              <input id="in-hud" type="checkbox" checked />
            </label>
            <label class="row" style="justify-content:space-between;">
              <span>Timer (MM:SS)</span>
              <input id="in-timer" type="text" placeholder="00:00" style="width:120px;" />
            </label>
            <label class="row" style="justify-content:space-between;">
              <span>Blue / Red Kills</span>
              <span class="row" style="gap:6px;">
                <input id="in-blue" type="number" min="0" placeholder="B" style="width:57px;" />
                <input id="in-red" type="number" min="0" placeholder="R" style="width:57px;" />
              </span>
            </label>
            <label class="row" style="justify-content:space-between;">
              <span>Blue / Red Gold</span>
              <span class="row" style="gap:6px;">
                <input id="in-blue-gold" type="text" placeholder="12.4k" style="width:74px;" />
                <input id="in-red-gold" type="text" placeholder="11.8k" style="width:74px;" />
              </span>
            </label>
            <label class="row" style="justify-content:space-between;">
              <span>Blue / Red Turrets</span>
              <span class="row" style="gap:6px;">
                <input id="in-blue-turrets" type="number" min="0" max="9" placeholder="B" style="width:57px;" />
                <input id="in-red-turrets" type="number" min="0" max="9" placeholder="R" style="width:57px;" />
              </span>
            </label>
            <label class="row" style="justify-content:space-between;">
              <span>Blue / Red Lords</span>
              <span class="row" style="gap:6px;">
                <input id="in-blue-lords" type="number" min="0" max="10" placeholder="B" style="width:57px;" />
                <input id="in-red-lords" type="number" min="0" max="10" placeholder="R" style="width:57px;" />
              </span>
            </label>
            <div class="row" style="margin-top:4px;">
              <button id="btn-accept-next" class="primary" disabled>Accept &amp; Next (Enter)</button>
              <button id="btn-next-flag" disabled>Next Flagged (<span id="flag-count">0</span>)</button>
            </div>
          </div>
          <p id="lbl-status" class="muted" style="margin-top:12px;"></p>
        </div>
      </div>
    </section>
  </div>

  <!-- HARNESS RUNNER VIEW -->
  <div id="view-run" style="display:none;">
    <section class="panel">
      <div class="row" style="margin-bottom: 12px;">
        <button id="btn-run-harness" class="primary" disabled>Run Full-Speed Harness</button>
        <span id="run-progress" class="muted">Load a .webm video and .jsonl labels to begin.</span>
      </div>
      <div id="harness-report"></div>
    </section>
  </div>
`;

let profile: Profile = loadProfileFromStorage();
let videoEl: HTMLVideoElement | null = null;
let labels: LabelRow[] = [];
let readerTimerPreds: (number | null)[] = [];
let readerBluePreds: (number | null)[] = [];
let readerRedPreds: (number | null)[] = [];
let flaggedIndices: number[] = [];
let cursor = 0;

const cropCanvases: Partial<Record<RegionName, HTMLCanvasElement>> = {};
function getCropCanvas(region: RegionName, w: number, h: number): HTMLCanvasElement {
  let c = cropCanvases[region];
  if (!c) {
    c = document.createElement('canvas');
    cropCanvases[region] = c;
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

function extractCropsFromVideo(video: HTMLVideoElement, prof: Profile): FrameCrops {
  const fw = video.videoWidth;
  const fh = video.videoHeight;

  const grab = (region: RegionName): RgbaImage => {
    const rect = region === 'anchor' ? prof.anchor : prof.fields[region];
    const px = cropRectToPixels(rect, fw, fh);
    const c = getCropCanvas(region, px.w, px.h);
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(video, px.x, px.y, px.w, px.h, 0, 0, px.w, px.h);
    const imgData = ctx.getImageData(0, 0, px.w, px.h);
    return { width: imgData.width, height: imgData.height, data: imgData.data };
  };

  const crops: FrameCrops = { anchor: grab('anchor') };
  for (const field of FIELD_NAMES) {
    crops[field] = grab(field);
  }
  return crops;
}

function cropToDataUrl(rgba: RgbaImage): string {
  const c = document.createElement('canvas');
  c.width = rgba.width;
  c.height = rgba.height;
  const ctx = c.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.data), rgba.width, rgba.height), 0, 0);
  return c.toDataURL('image/png');
}

async function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  const clamped = Math.max(0, Math.min(video.duration || 0, timeSec));
  if (Math.abs(video.currentTime - clamped) < 0.005) return;
  await new Promise<void>((resolve) => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = clamped;
  });
}

// Tabs
const tabLabel = document.getElementById('tab-label') as HTMLButtonElement;
const tabRun = document.getElementById('tab-run') as HTMLButtonElement;
const viewLabel = document.getElementById('view-label')!;
const viewRun = document.getElementById('view-run')!;

tabLabel.addEventListener('click', () => {
  tabLabel.classList.add('active');
  tabRun.classList.remove('active');
  viewLabel.style.display = '';
  viewRun.style.display = 'none';
});

tabRun.addEventListener('click', () => {
  tabRun.classList.add('active');
  tabLabel.classList.remove('active');
  viewRun.style.display = '';
  viewLabel.style.display = 'none';
});

const hInfo = document.getElementById('h-info')!;
const lblStatus = document.getElementById('lbl-status')!;
const lblCursor = document.getElementById('lbl-cursor')!;
const lblTime = document.getElementById('lbl-time')!;
const flagCountEl = document.getElementById('flag-count')!;
const lblCanvas = document.getElementById('lbl-canvas') as HTMLCanvasElement;

const inHud = document.getElementById('in-hud') as HTMLInputElement;
const inTimer = document.getElementById('in-timer') as HTMLInputElement;
const inBlue = document.getElementById('in-blue') as HTMLInputElement;
const inRed = document.getElementById('in-red') as HTMLInputElement;
const inBlueGold = document.getElementById('in-blue-gold') as HTMLInputElement;
const inRedGold = document.getElementById('in-red-gold') as HTMLInputElement;
const inBlueTurrets = document.getElementById('in-blue-turrets') as HTMLInputElement;
const inRedTurrets = document.getElementById('in-red-turrets') as HTMLInputElement;
const inBlueLords = document.getElementById('in-blue-lords') as HTMLInputElement;
const inRedLords = document.getElementById('in-red-lords') as HTMLInputElement;

const btnInitLabels = document.getElementById('btn-init-labels') as HTMLButtonElement;
const btnAutoTimer = document.getElementById('btn-auto-timer') as HTMLButtonElement;
const btnAutoKills = document.getElementById('btn-auto-kills') as HTMLButtonElement;
const btnExportJsonl = document.getElementById('btn-export-jsonl') as HTMLButtonElement;
const btnStepPrev = document.getElementById('btn-step-prev') as HTMLButtonElement;
const btnStepNext = document.getElementById('btn-step-next') as HTMLButtonElement;
const btnAcceptNext = document.getElementById('btn-accept-next') as HTMLButtonElement;
const btnNextFlag = document.getElementById('btn-next-flag') as HTMLButtonElement;
const btnRunHarness = document.getElementById('btn-run-harness') as HTMLButtonElement;
const runProgressEl = document.getElementById('run-progress')!;
const reportEl = document.getElementById('harness-report')!;

function updateButtonStates(): void {
  const hasVid = Boolean(videoEl);
  const hasLbl = labels.length > 0;
  btnInitLabels.disabled = !hasVid;
  btnAutoTimer.disabled = !hasLbl;
  btnAutoKills.disabled = !hasLbl;
  btnExportJsonl.disabled = !hasLbl;
  btnStepPrev.disabled = !hasLbl || cursor <= 0;
  btnStepNext.disabled = !hasLbl || cursor >= labels.length - 1;
  btnAcceptNext.disabled = !hasLbl;
  btnNextFlag.disabled = flaggedIndices.length === 0;
  flagCountEl.textContent = String(flaggedIndices.length);
  btnRunHarness.disabled = !(hasVid && hasLbl);
}

async function showLabelAt(idx: number): Promise<void> {
  if (!labels.length) return;
  cursor = Math.max(0, Math.min(labels.length - 1, idx));
  const row = labels[cursor];
  lblCursor.textContent = `${cursor + 1} / ${labels.length}`;
  lblTime.textContent = `${row.t.toFixed(2)}s`;

  inHud.checked = row.hud;
  inTimer.value = row.timer !== null ? formatSecondsAsTimer(row.timer) : '';
  inBlue.value = row.blueKills !== null ? String(row.blueKills) : '';
  inRed.value = row.redKills !== null ? String(row.redKills) : '';
  inBlueGold.value = row.blueGold != null ? formatGoldValue(row.blueGold) : '';
  inRedGold.value = row.redGold != null ? formatGoldValue(row.redGold) : '';
  inBlueTurrets.value = row.blueTurrets != null ? String(row.blueTurrets) : '';
  inRedTurrets.value = row.redTurrets != null ? String(row.redTurrets) : '';
  inBlueLords.value = row.blueLords != null ? String(row.blueLords) : '';
  inRedLords.value = row.redLords != null ? String(row.redLords) : '';

  if (videoEl) {
    await seekVideo(videoEl, row.t);
    lblCanvas.width = videoEl.videoWidth;
    lblCanvas.height = videoEl.videoHeight;
    lblCanvas.getContext('2d')!.drawImage(videoEl, 0, 0);
  }

  updateButtonStates();
}

function parseOptionalIntInput(el: HTMLInputElement, hud: boolean): number | null {
  if (!hud || el.value.trim() === '') return null;
  const n = Number(el.value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function commitCurrentInputs(): void {
  if (!labels[cursor]) return;
  const hud = inHud.checked;
  const timer = hud && inTimer.value.trim() ? parseTimerString(inTimer.value) : null;
  labels[cursor] = {
    t: labels[cursor].t,
    hud,
    timer: Number.isFinite(timer) ? timer : null,
    blueKills: parseOptionalIntInput(inBlue, hud),
    redKills: parseOptionalIntInput(inRed, hud),
    blueGold: hud && inBlueGold.value.trim() ? parseGoldString(inBlueGold.value) : null,
    redGold: hud && inRedGold.value.trim() ? parseGoldString(inRedGold.value) : null,
    blueTurrets: parseOptionalIntInput(inBlueTurrets, hud),
    redTurrets: parseOptionalIntInput(inRedTurrets, hud),
    blueLords: parseOptionalIntInput(inBlueLords, hud),
    redLords: parseOptionalIntInput(inRedLords, hud),
  };
}

// File inputs
(document.getElementById('h-video') as HTMLInputElement).addEventListener('change', (ev) => {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  if (videoEl) URL.revokeObjectURL(videoEl.src);
  const v = document.createElement('video');
  v.src = URL.createObjectURL(file);
  v.muted = true;
  v.preload = 'auto';
  v.addEventListener('loadedmetadata', () => {
    videoEl = v;
    const baseName = file.name.replace(/\.[^.]+$/, '');
    (document.getElementById('match-id') as HTMLInputElement).value = baseName;
    hInfo.textContent = `Loaded ${file.name} (${v.videoWidth}×${v.videoHeight}, ${v.duration.toFixed(1)}s) | Profile: ${profile.name}`;
    updateButtonStates();
  });
});

(document.getElementById('h-labels') as HTMLInputElement).addEventListener('change', async (ev) => {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  labels = parseLabelsJsonl(await file.text());
  cursor = 0;
  lblStatus.textContent = `Loaded ${labels.length} label rows from ${file.name}.`;
  await showLabelAt(0);
});

(document.getElementById('h-profile') as HTMLInputElement).addEventListener('change', async (ev) => {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  profile = normalizeProfile(JSON.parse(await file.text()) as Partial<Profile>);
  hInfo.textContent = `Loaded profile "${profile.name}" (${profile.templates.length} templates).`;
});

// Scan video every 0.5s & pre-fill with reader
btnInitLabels.addEventListener('click', async () => {
  if (!videoEl) return;
  const pipeline = new HudPipeline(profile);
  const duration = videoEl.duration || 0;
  labels = [];
  readerTimerPreds = [];
  readerBluePreds = [];
  readerRedPreds = [];
  flaggedIndices = [];

  lblStatus.textContent = 'Scanning video at 0.5s intervals...';
  for (let t = 0; t <= duration; t += STEP_SEC) {
    await seekVideo(videoEl, t);
    const crops = extractCropsFromVideo(videoEl, profile);
    const res = pipeline.processCrops(crops, t * 1000, { ignoreSchedule: true });
    labels.push({
      t: Number(t.toFixed(3)),
      hud: res.hudVisible,
      timer: res.hudVisible ? res.reads.timer.value : null,
      blueKills: res.hudVisible ? res.reads.blueKills.value : null,
      redKills: res.hudVisible ? res.reads.redKills.value : null,
      blueGold: res.hudVisible ? res.reads.blueGold.value : null,
      redGold: res.hudVisible ? res.reads.redGold.value : null,
      blueTurrets: res.hudVisible ? res.reads.blueTurrets.value : null,
      redTurrets: res.hudVisible ? res.reads.redTurrets.value : null,
      blueLords: res.hudVisible ? res.reads.blueLords.value : null,
      redLords: res.hudVisible ? res.reads.redLords.value : null,
    });
    readerTimerPreds.push(res.reads.timer.value);
    readerBluePreds.push(res.reads.blueKills.value);
    readerRedPreds.push(res.reads.redKills.value);
  }

  lblStatus.textContent = `Pre-filled ${labels.length} frames. Confirm one timer frame and use Auto-label Timer.`;
  await showLabelAt(0);
});

btnAutoTimer.addEventListener('click', () => {
  commitCurrentInputs();
  const anchor = labels[cursor];
  if (!anchor || anchor.timer === null) {
    lblStatus.textContent = 'Enter a valid MM:SS timer on the current frame first.';
    return;
  }
  const res = autoLabelTimer(labels, anchor.t, anchor.timer, readerTimerPreds);
  labels = res.rows;
  flaggedIndices = res.flaggedIndices;
  lblStatus.textContent = `Auto-labelled timer for ${labels.length} frames. ${flaggedIndices.length} disagreements flagged for review.`;
  void showLabelAt(cursor);
});

btnAutoKills.addEventListener('click', () => {
  commitCurrentInputs();
  const blueTrans = findKillTransitionIndices(readerBluePreds);
  const redTrans = findKillTransitionIndices(readerRedPreds);
  const merged = Array.from(new Set([...blueTrans, ...redTrans])).sort((a, b) => a - b);

  const blueConfirmed = blueTrans
    .map((idx) => ({ index: idx, value: labels[idx]?.blueKills }))
    .filter((x): x is { index: number; value: number } => typeof x.value === 'number');
  const redConfirmed = redTrans
    .map((idx) => ({ index: idx, value: labels[idx]?.redKills }))
    .filter((x): x is { index: number; value: number } => typeof x.value === 'number');

  labels = fillKillStretches(labels, 'blueKills', blueConfirmed);
  labels = fillKillStretches(labels, 'redKills', redConfirmed);
  flaggedIndices = merged;

  lblStatus.textContent = `Filled kill stretches. ${merged.length} kill-transition frames flagged — use "Next Flagged" to verify each.`;
  void showLabelAt(merged[0] ?? cursor);
});

btnStepPrev.addEventListener('click', () => {
  commitCurrentInputs();
  void showLabelAt(cursor - 1);
});

btnStepNext.addEventListener('click', () => {
  commitCurrentInputs();
  void showLabelAt(cursor + 1);
});

btnAcceptNext.addEventListener('click', () => {
  commitCurrentInputs();
  if (cursor < labels.length - 1) {
    void showLabelAt(cursor + 1);
  }
});

btnNextFlag.addEventListener('click', () => {
  commitCurrentInputs();
  const next = flaggedIndices.find((i) => i > cursor) ?? flaggedIndices[0];
  if (next !== undefined) void showLabelAt(next);
});

window.addEventListener('keydown', (ev) => {
  if (viewLabel.style.display === 'none' || !labels.length) return;
  if (ev.key === 'Enter') {
    ev.preventDefault();
    commitCurrentInputs();
    if (cursor < labels.length - 1) void showLabelAt(cursor + 1);
  }
});

btnExportJsonl.addEventListener('click', () => {
  commitCurrentInputs();
  const matchId = (document.getElementById('match-id') as HTMLInputElement).value.trim() || 'match01';
  const text = serializeLabelsJsonl(labels);
  const blob = new Blob([text], { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${matchId}.jsonl`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  lblStatus.textContent = `Exported ${labels.length} rows as ${matchId}.jsonl (save under labels/ or labels/test/).`;
});

btnRunHarness.addEventListener('click', async () => {
  if (!videoEl || !labels.length) return;
  btnRunHarness.disabled = true;
  const pipeline = new HudPipeline(profile);
  const evaluator = new HarnessEvaluator();

  for (let i = 0; i < labels.length; i++) {
    const row = labels[i];
    await seekVideo(videoEl, row.t);
    const t0 = performance.now();
    const crops = extractCropsFromVideo(videoEl, profile);
    const res = pipeline.processCrops(crops, row.t * 1000, { ignoreSchedule: true });
    const elapsed = performance.now() - t0;

    evaluator.recordFrame(row, res.validated, elapsed, (field: FieldName) => {
      const crop = crops[field];
      return crop ? cropToDataUrl(crop) : undefined;
    });

    if (i % 10 === 0 || i === labels.length - 1) {
      runProgressEl.textContent = `Evaluated ${i + 1} / ${labels.length} frames...`;
    }
  }

  const report = evaluator.buildReport();
  renderHarnessReport(report);
  runProgressEl.textContent = `Completed ${report.framesEvaluated} frames.`;
  btnRunHarness.disabled = false;
});

function renderHarnessReport(r: HarnessReport): void {
  const wrongPass = r.overall.wrongButAcceptedRate < 0.001;
  const refusedPass = r.overall.refusedRate < 0.02;
  const medPass = r.medianMs < 10;
  const p99Pass = r.p99Ms < 25;

  reportEl.innerHTML = `
    <div class="grid-4" style="margin-bottom: 16px;">
      <div class="stat-box">
        <div class="stat-label">Wrong but Accepted</div>
        <div class="stat-value" style="color:${wrongPass ? 'var(--ok)' : 'var(--err)'}">
          ${r.overall.wrongButAccepted} (${(r.overall.wrongButAcceptedRate * 100).toFixed(3)}%)
        </div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Refused Rate</div>
        <div class="stat-value" style="color:${refusedPass ? 'var(--ok)' : 'var(--warn)'}">
          ${(r.overall.refusedRate * 100).toFixed(2)}%
        </div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Frame ms (Median / P99)</div>
        <div class="stat-value" style="color:${medPass && p99Pass ? 'var(--ok)' : 'var(--warn)'}">
          ${r.medianMs.toFixed(2)} / ${r.p99Ms.toFixed(2)}
        </div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Accepted Reads</div>
        <div class="stat-value">${r.overall.acceptedReads}</div>
      </div>
    </div>

    ${
      !r.overall.hasStatisticalPower
        ? `<p style="color:var(--warn);">Note: ${r.overall.acceptedReads} accepted reads is below 3,000. You need at least 3,000 accepted reads with 0 errors to support the &lt; 1 in 1,000 claim.</p>`
        : ''
    }

    <table>
      <thead>
        <tr>
          <th>Field</th>
          <th>Labelled Reads</th>
          <th>Accepted</th>
          <th>Wrong-but-Accepted</th>
          <th>Wrong Rate</th>
          <th>Refused Rate</th>
        </tr>
      </thead>
      <tbody>
        ${FIELD_NAMES.map((f) => {
          const s = r.byField[f];
          return `
            <tr>
              <td><strong>${f}</strong></td>
              <td>${s.totalLabelledReads}</td>
              <td>${s.acceptedReads}</td>
              <td>${s.wrongButAccepted}</td>
              <td>${(s.wrongButAcceptedRate * 100).toFixed(3)}%</td>
              <td>${(s.refusedRate * 100).toFixed(2)}%</td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>

    <h3 style="margin-top: 18px;">Wrong-but-Accepted Reads (${r.wrongCases.length})</h3>
    ${
      r.wrongCases.length === 0
        ? '<p class="muted">None! Zero wrong-but-accepted reads.</p>'
        : `<table>
            <thead>
              <tr><th>Time</th><th>Field</th><th>Expected</th><th>Actual</th><th>Conf</th><th>Crop</th></tr>
            </thead>
            <tbody>
              ${r.wrongCases
                .map(
                  (c) => `
                <tr>
                  <td>${c.t.toFixed(2)}s</td>
                  <td>${c.field}</td>
                  <td>${c.expected === -1 ? 'HUD hidden' : formatFieldValue(c.field, c.expected)}</td>
                  <td style="color:var(--err); font-weight:700;">${formatFieldValue(c.field, c.actual)}</td>
                  <td>${c.confidence.toFixed(3)}</td>
                  <td>${c.cropDataUrl ? `<img src="${c.cropDataUrl}" class="pixelated" style="height:28px; border:1px solid var(--border);" />` : '—'}</td>
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>`
    }
  `;
}

updateButtonStates();
