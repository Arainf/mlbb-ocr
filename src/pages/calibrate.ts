import { compareAnchor, createAnchorReference } from '../shared/anchor.ts';
import {
  cropRectToPixels,
  createDefaultProfile,
  deleteProfileFromStore,
  detectAspectLabel,
  groupProfilesByAspect,
  loadProfileStore,
  normalizeProfile,
  saveProfileStore,
  upsertProfileInStore,
} from '../shared/profile.ts';
import {
  FIELD_NAMES,
  GLYPH_HEIGHT,
  GLYPH_LABELS,
  GLYPH_WIDTH,
  REGION_NAMES,
  type CropRect,
  type FieldName,
  type GlyphLabel,
  type Profile,
  type RegionName,
  type RgbaImage,
} from '../shared/types.ts';
import { bitsToUint8Array } from '../worker/read/normalize.ts';
import { extractFieldGlyphs, type ExtractedGlyph } from '../worker/read/reader.ts';

const REGION_COLORS: Record<RegionName, string> = {
  timer: '#fbbf24',
  blueKills: '#4da6ff',
  redKills: '#ff5c6c',
  blueGold: '#f59e0b',
  redGold: '#fb923c',
  blueTurrets: '#38bdf8',
  redTurrets: '#f43f5e',
  blueLords: '#a78bfa',
  redLords: '#c084fc',
  anchor: '#22c55e',
};

const app = document.getElementById('app')!;
app.innerHTML = `
  <section class="panel">
    <div class="row" style="justify-content: space-between;">
      <div class="row">
        <button id="btn-live-snap" class="primary">Grab Frame from Live Window</button>
        <label class="btn" style="display:inline-flex; align-items:center; gap:6px;">
          Load .webm / video
          <input id="input-video" type="file" accept="video/*,.webm" style="display:none;" />
        </label>
        <button id="btn-prev-frame" disabled>◀ -0.5s</button>
        <button id="btn-next-frame" disabled>+0.5s ▶</button>
        <span id="video-time" class="muted">No frame loaded</span>
      </div>
      <div class="row">
        <select id="profile-select" title="Saved profiles grouped by aspect ratio"></select>
        <input id="profile-name" type="text" placeholder="Profile name" style="width:130px;" />
        <input id="profile-aspect" type="text" placeholder="16:9" style="width:68px;" title="Aspect ratio (e.g. 16:9, 19.5:9)" />
        <button id="btn-new-profile">+ New</button>
        <button id="btn-save" class="primary">Save Profile</button>
        <button id="btn-export">Export JSON</button>
        <label class="btn" style="display:inline-flex; align-items:center;">
          Import JSON
          <input id="input-import" type="file" accept=".json" style="display:none;" />
        </label>
        <button id="btn-reset-default" class="danger">Delete / Reset</button>
      </div>
    </div>
    <p id="cal-status" class="muted" style="margin:8px 0 0 0;"></p>
  </section>

  <section class="panel">
    <div class="row" style="margin-bottom: 10px;">
      <span class="muted">Draw rectangle for:</span>
      ${REGION_NAMES.map(
        (r, i) => `
        <button class="region-btn ${i === 0 ? 'active' : ''}" data-region="${r}" style="border-left: 4px solid ${REGION_COLORS[r]}">
          ${r}
        </button>
      `,
      ).join('')}
      <button id="btn-capture-anchor" style="margin-left:auto;">Capture Anchor Reference</button>
      <label class="muted" style="font-size:12px;">
        Min Sim:
        <input id="anchor-sim" type="number" step="0.02" min="0.5" max="0.99" value="0.85" style="width:68px;" />
      </label>
      <span id="anchor-badge" class="pill held">Anchor: Not Set</span>
    </div>
    <div style="overflow:auto; max-height: 540px; border: 1px solid var(--border); border-radius: 6px; background: #05070b;">
      <canvas id="frame-canvas" width="960" height="540" style="width:100%; height:auto; display:block; cursor:crosshair;"></canvas>
    </div>
  </section>

  <section class="grid-2">
    <div class="panel">
      <h2>Colour Thresholds &amp; Crop Preview</h2>
      <div class="row" style="margin-bottom: 10px;">
        <label>Field:
          <select id="thresh-field">
            ${FIELD_NAMES.map((f) => `<option value="${f}">${f}</option>`).join('')}
          </select>
        </label>
        <label>Colour: <input id="thresh-color" type="color" value="#f5f5f5" /></label>
        <label>Max Dist: <input id="thresh-dist" type="number" min="10" max="440" value="105" style="width:66px;" /></label>
        <label>Min Luma: <input id="thresh-luma" type="number" min="0" max="255" value="150" style="width:66px;" /></label>
      </div>
      <div class="row" style="margin-bottom: 10px;">
        <label class="muted" style="font-size:12px;">
          <input id="gold-earned" type="checkbox" checked />
          HUD gold is total earned (enforce never-goes-back)
        </label>
      </div>
      <div class="row">
        <div>
          <div class="stat-label">Raw Crop (4×)</div>
          <canvas id="thresh-raw" class="preview-canvas pixelated" width="160" height="64"></canvas>
        </div>
        <div>
          <div class="stat-label">Thresholded Binary (4×)</div>
          <canvas id="thresh-bin" class="preview-canvas pixelated" width="160" height="64"></canvas>
        </div>
      </div>
    </div>

    <div class="panel">
      <h2>Template Tool (Phase 3 &amp; 6)</h2>
      <p class="muted" style="margin-top:0; font-size:12px;">
        Click a segmented 16×24 glyph below, then click its label (0–9, :, k, or .) to add it to the profile.
      </p>
      <div id="extracted-glyphs" class="glyph-grid" style="margin-bottom: 12px;"></div>
      <div class="row" id="label-buttons" style="margin-bottom: 12px;">
        ${GLYPH_LABELS.map((lbl) => `<button class="lbl-btn" data-label="${lbl}">${lbl}</button>`).join('')}
      </div>
      <div class="stat-label" style="margin-bottom: 6px;">Saved Templates (<span id="template-count">0</span>)</div>
      <div id="saved-templates" class="glyph-grid" style="max-height: 160px; overflow: auto;"></div>
    </div>
  </section>
`;

let profileStore = loadProfileStore();
let profile: Profile =
  profileStore.profiles.find((p) => p.name === profileStore.activeProfileName) ??
  profileStore.profiles[0] ??
  createDefaultProfile();
let activeRegion: RegionName = 'timer';
let activeField: FieldName = 'timer';
let selectedGlyphIdx: number | null = null;
let currentExtracted: ExtractedGlyph[] = [];

// Source frame stored in an offscreen full-res canvas ONLY during /calibrate editing
const sourceCanvas = document.createElement('canvas');
const sourceCtx = sourceCanvas.getContext('2d', { willReadFrequently: true })!;
let hasFrame = false;

const frameCanvas = document.getElementById('frame-canvas') as HTMLCanvasElement;
const frameCtx = frameCanvas.getContext('2d')!;
const calStatus = document.getElementById('cal-status')!;
const videoTimeEl = document.getElementById('video-time')!;
const profileSelect = document.getElementById('profile-select') as HTMLSelectElement;
const profileNameInput = document.getElementById('profile-name') as HTMLInputElement;
const profileAspectInput = document.getElementById('profile-aspect') as HTMLInputElement;
const anchorSimInput = document.getElementById('anchor-sim') as HTMLInputElement;
const anchorBadge = document.getElementById('anchor-badge')!;

const threshFieldSelect = document.getElementById('thresh-field') as HTMLSelectElement;
const threshColorInput = document.getElementById('thresh-color') as HTMLInputElement;
const threshDistInput = document.getElementById('thresh-dist') as HTMLInputElement;
const threshLumaInput = document.getElementById('thresh-luma') as HTMLInputElement;
const goldEarnedInput = document.getElementById('gold-earned') as HTMLInputElement;
const threshRawCanvas = document.getElementById('thresh-raw') as HTMLCanvasElement;
const threshBinCanvas = document.getElementById('thresh-bin') as HTMLCanvasElement;

const extractedGlyphsEl = document.getElementById('extracted-glyphs')!;
const savedTemplatesEl = document.getElementById('saved-templates')!;
const templateCountEl = document.getElementById('template-count')!;

const btnPrevFrame = document.getElementById('btn-prev-frame') as HTMLButtonElement;
const btnNextFrame = document.getElementById('btn-next-frame') as HTMLButtonElement;

let loadedVideo: HTMLVideoElement | null = null;

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')
  );
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  return {
    r: parseInt(clean.slice(0, 2), 16) || 0,
    g: parseInt(clean.slice(2, 4), 16) || 0,
    b: parseInt(clean.slice(4, 6), 16) || 0,
  };
}

function renderProfileSelect(): void {
  profileSelect.innerHTML = '';
  const grouped = groupProfilesByAspect(profileStore.profiles);
  for (const [aspect, list] of grouped.entries()) {
    const group = document.createElement('optgroup');
    group.label = `Aspect ${aspect}`;
    for (const p of list) {
      const opt = document.createElement('option');
      opt.value = p.name;
      opt.textContent = `${p.name} (${p.templates.length} tmpl)`;
      if (p.name === profile.name) opt.selected = true;
      group.appendChild(opt);
    }
    profileSelect.appendChild(group);
  }
}

function syncProfileToUi(): void {
  renderProfileSelect();
  profileNameInput.value = profile.name;
  profileAspectInput.value = profile.aspect;
  anchorSimInput.value = String(profile.anchorRef?.minSimilarity ?? 0.85);
  goldEarnedInput.checked = profile.validation.goldIsEarned;
  syncThresholdControls();
  renderSavedTemplates();
  renderFrameOverlay();
  refreshFieldInspection();
}

profileSelect.addEventListener('change', () => {
  const chosen = profileStore.profiles.find((p) => p.name === profileSelect.value);
  if (!chosen) return;
  profile = normalizeProfile(chosen);
  profileStore.activeProfileName = profile.name;
  saveProfileStore(profileStore);
  syncProfileToUi();
  calStatus.textContent = `Switched to profile "${profile.name}" (${profile.aspect}, test set: ${profile.testSetDir ?? 'default'}).`;
});

document.getElementById('btn-new-profile')!.addEventListener('click', () => {
  const aspect = hasFrame
    ? detectAspectLabel(sourceCanvas.width, sourceCanvas.height)
    : '16:9';
  const name = `setup-${aspect.replace(/[^0-9.]/g, 'x')}-${profileStore.profiles.length + 1}`;
  const created = createDefaultProfile();
  created.name = name;
  created.aspect = aspect;
  created.testSetDir = `labels/test/${name}`;
  profile = created;
  profileStore = upsertProfileInStore(profileStore, profile);
  saveProfileStore(profileStore);
  syncProfileToUi();
  calStatus.textContent = `Created new profile "${name}" (${aspect}).`;
});

goldEarnedInput.addEventListener('change', () => {
  profile.validation.goldIsEarned = goldEarnedInput.checked;
});

function syncThresholdControls(): void {
  const th = profile.thresholds[activeField];
  threshColorInput.value = rgbToHex(th.r, th.g, th.b);
  threshDistInput.value = String(th.maxDist);
  threshLumaInput.value = String(th.minLuma);
}

function getRegionRect(region: RegionName): CropRect {
  return region === 'anchor' ? profile.anchor : profile.fields[region];
}

function setRegionRect(region: RegionName, rect: CropRect): void {
  if (region === 'anchor') {
    profile.anchor = rect;
  } else {
    profile.fields[region] = rect;
  }
}

function getCropRgba(region: RegionName): RgbaImage | null {
  if (!hasFrame) return null;
  const px = cropRectToPixels(getRegionRect(region), sourceCanvas.width, sourceCanvas.height);
  const imgData = sourceCtx.getImageData(px.x, px.y, px.w, px.h);
  return { width: imgData.width, height: imgData.height, data: imgData.data };
}

function renderFrameOverlay(): void {
  if (!hasFrame) {
    frameCtx.fillStyle = '#05070b';
    frameCtx.fillRect(0, 0, frameCanvas.width, frameCanvas.height);
    frameCtx.fillStyle = '#8b9bb4';
    frameCtx.font = '16px system-ui';
    frameCtx.fillText('Load a .webm recording or grab a live frame to draw HUD crop rectangles.', 24, 42);
    return;
  }

  frameCanvas.width = sourceCanvas.width;
  frameCanvas.height = sourceCanvas.height;
  frameCtx.drawImage(sourceCanvas, 0, 0);

  for (const region of REGION_NAMES) {
    const px = cropRectToPixels(getRegionRect(region), sourceCanvas.width, sourceCanvas.height);
    frameCtx.strokeStyle = REGION_COLORS[region];
    frameCtx.lineWidth = region === activeRegion ? 3 : 2;
    frameCtx.strokeRect(px.x, px.y, px.w, px.h);

    frameCtx.fillStyle = REGION_COLORS[region];
    frameCtx.font = 'bold 14px system-ui';
    frameCtx.fillText(region, px.x, Math.max(16, px.y - 5));
  }

  // Update live anchor status badge on current frame
  const anchorCrop = getCropRgba('anchor');
  if (anchorCrop && profile.anchorRef) {
    const res = compareAnchor(anchorCrop, profile.anchorRef);
    anchorBadge.textContent = `Anchor: ${res.visible ? 'Visible' : 'Hidden'} (${(res.similarity * 100).toFixed(0)}%)`;
    anchorBadge.className = res.visible ? 'pill ok' : 'pill hidden';
  } else if (profile.anchorRef) {
    anchorBadge.textContent = 'Anchor: Saved';
    anchorBadge.className = 'pill ok';
  } else {
    anchorBadge.textContent = 'Anchor: Not Set';
    anchorBadge.className = 'pill held';
  }
}

function drawGlyphCanvas(bits: Uint8Array, w = GLYPH_WIDTH, h = GLYPH_HEIGHT, scale = 3): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w * scale;
  c.height = h * scale;
  c.className = 'pixelated';
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#05070b';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#e6edf7';
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (bits[y * w + x]) {
        ctx.fillRect(x * scale, y * scale, scale, scale);
      }
    }
  }
  return c;
}

function refreshFieldInspection(): void {
  const crop = getCropRgba(activeField);
  if (!crop) return;

  // Draw raw 4x crop
  const scale = 4;
  threshRawCanvas.width = crop.width * scale;
  threshRawCanvas.height = crop.height * scale;
  const rawOff = new OffscreenCanvas(crop.width, crop.height);
  rawOff.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(crop.data), crop.width, crop.height), 0, 0);
  const rctx = threshRawCanvas.getContext('2d')!;
  rctx.imageSmoothingEnabled = false;
  rctx.drawImage(rawOff, 0, 0, threshRawCanvas.width, threshRawCanvas.height);

  // Extract binary + glyphs
  const { binary, glyphs } = extractFieldGlyphs(crop, activeField, profile.thresholds[activeField]);
  currentExtracted = glyphs;
  if (selectedGlyphIdx !== null && selectedGlyphIdx >= glyphs.length) {
    selectedGlyphIdx = null;
  }

  // Draw thresholded binary 4x
  threshBinCanvas.width = binary.width * scale;
  threshBinCanvas.height = binary.height * scale;
  const bctx = threshBinCanvas.getContext('2d')!;
  bctx.fillStyle = '#05070b';
  bctx.fillRect(0, 0, threshBinCanvas.width, threshBinCanvas.height);
  bctx.fillStyle = '#ffffff';
  for (let y = 0; y < binary.height; y++) {
    for (let x = 0; x < binary.width; x++) {
      if (binary.data[y * binary.width + x]) {
        bctx.fillRect(x * scale, y * scale, scale, scale);
      }
    }
  }

  // Render segmented glyphs for Template tool
  extractedGlyphsEl.innerHTML = '';
  glyphs.forEach((g, idx) => {
    const card = document.createElement('div');
    card.className = `glyph-card${selectedGlyphIdx === idx ? ' selected' : ''}`;
    card.appendChild(drawGlyphCanvas(g.normalized, GLYPH_WIDTH, GLYPH_HEIGHT, 2));
    const cap = document.createElement('div');
    cap.className = 'muted';
    cap.style.fontSize = '11px';
    cap.textContent = `#${idx + 1} (${g.box.pixelCount}px)`;
    card.appendChild(cap);
    card.addEventListener('click', () => {
      selectedGlyphIdx = idx;
      refreshFieldInspection();
    });
    extractedGlyphsEl.appendChild(card);
  });
}

function renderSavedTemplates(): void {
  templateCountEl.textContent = String(profile.templates.length);
  savedTemplatesEl.innerHTML = '';
  for (const tmpl of profile.templates) {
    const card = document.createElement('div');
    card.className = 'glyph-card';
    card.title = 'Click to remove template';
    card.appendChild(drawGlyphCanvas(bitsToUint8Array(tmpl.bits), tmpl.width, tmpl.height, 2));
    const cap = document.createElement('div');
    cap.style.fontSize = '12px';
    cap.style.fontWeight = '700';
    cap.textContent = tmpl.label;
    card.appendChild(cap);
    card.addEventListener('click', () => {
      profile.templates = profile.templates.filter((t) => t.id !== tmpl.id);
      renderSavedTemplates();
    });
    savedTemplatesEl.appendChild(card);
  }
}

// Mouse rectangle drawing on frameCanvas
let dragging = false;
let dragStartX = 0;
let dragStartY = 0;

function canvasCoords(ev: MouseEvent): { x: number; y: number } {
  const rect = frameCanvas.getBoundingClientRect();
  const scaleX = frameCanvas.width / rect.width;
  const scaleY = frameCanvas.height / rect.height;
  return {
    x: Math.max(0, Math.min(frameCanvas.width, (ev.clientX - rect.left) * scaleX)),
    y: Math.max(0, Math.min(frameCanvas.height, (ev.clientY - rect.top) * scaleY)),
  };
}

frameCanvas.addEventListener('mousedown', (ev) => {
  if (!hasFrame) return;
  const pt = canvasCoords(ev);
  dragging = true;
  dragStartX = pt.x;
  dragStartY = pt.y;
});

frameCanvas.addEventListener('mousemove', (ev) => {
  if (!dragging || !hasFrame) return;
  const pt = canvasCoords(ev);
  const x = Math.min(dragStartX, pt.x) / sourceCanvas.width;
  const y = Math.min(dragStartY, pt.y) / sourceCanvas.height;
  const w = Math.max(2, Math.abs(pt.x - dragStartX)) / sourceCanvas.width;
  const h = Math.max(2, Math.abs(pt.y - dragStartY)) / sourceCanvas.height;
  setRegionRect(activeRegion, { x, y, w, h });
  renderFrameOverlay();
});

window.addEventListener('mouseup', () => {
  if (!dragging) return;
  dragging = false;
  refreshFieldInspection();
});

// Region selection buttons
document.querySelectorAll<HTMLButtonElement>('.region-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeRegion = btn.dataset.region as RegionName;
    document.querySelectorAll('.region-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    if (activeRegion !== 'anchor') {
      activeField = activeRegion;
      threshFieldSelect.value = activeField;
      syncThresholdControls();
      refreshFieldInspection();
    }
    renderFrameOverlay();
  });
});

// Threshold controls
threshFieldSelect.addEventListener('change', () => {
  activeField = threshFieldSelect.value as FieldName;
  syncThresholdControls();
  refreshFieldInspection();
});

const updateThresholdFromInputs = () => {
  const rgb = hexToRgb(threshColorInput.value);
  profile.thresholds[activeField] = {
    r: rgb.r,
    g: rgb.g,
    b: rgb.b,
    maxDist: Number(threshDistInput.value) || 100,
    minLuma: Number(threshLumaInput.value) || 120,
  };
  refreshFieldInspection();
};

threshColorInput.addEventListener('input', updateThresholdFromInputs);
threshDistInput.addEventListener('input', updateThresholdFromInputs);
threshLumaInput.addEventListener('input', updateThresholdFromInputs);

// Template assignment buttons
document.querySelectorAll<HTMLButtonElement>('.lbl-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (selectedGlyphIdx === null || !currentExtracted[selectedGlyphIdx]) {
      calStatus.textContent = 'Select a segmented glyph first.';
      return;
    }
    const label = btn.dataset.label as GlyphLabel;
    const glyph = currentExtracted[selectedGlyphIdx];
    profile.templates.push({
      id: `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label,
      width: GLYPH_WIDTH,
      height: GLYPH_HEIGHT,
      bits: glyph.bits,
    });
    calStatus.textContent = `Added template for "${label}". Remember to click Save Profile.`;
    renderSavedTemplates();
  });
});

// Capture anchor reference
document.getElementById('btn-capture-anchor')!.addEventListener('click', () => {
  const crop = getCropRgba('anchor');
  if (!crop) {
    calStatus.textContent = 'Load a frame first before capturing the anchor reference.';
    return;
  }
  const minSim = Number(anchorSimInput.value) || 0.85;
  profile.anchorRef = createAnchorReference(crop, minSim);
  calStatus.textContent = `Anchor reference captured (${profile.anchorRef.width}×${profile.anchorRef.height}, minSim=${minSim}).`;
  renderFrameOverlay();
});

anchorSimInput.addEventListener('input', () => {
  if (profile.anchorRef) {
    profile.anchorRef.minSimilarity = Number(anchorSimInput.value) || 0.85;
    renderFrameOverlay();
  }
});

// Live window snapshot
document.getElementById('btn-live-snap')!.addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    await new Promise((r) => setTimeout(r, 150));
    sourceCanvas.width = video.videoWidth;
    sourceCanvas.height = video.videoHeight;
    sourceCtx.drawImage(video, 0, 0);
    hasFrame = true;
    for (const track of stream.getTracks()) track.stop();
    videoTimeEl.textContent = `Live snapshot (${sourceCanvas.width}×${sourceCanvas.height})`;
    renderFrameOverlay();
    refreshFieldInspection();
  } catch (err) {
    calStatus.textContent = `Snapshot cancelled: ${err instanceof Error ? err.message : String(err)}`;
  }
});

// Load video file & step frames
const inputVideo = document.getElementById('input-video') as HTMLInputElement;
inputVideo.addEventListener('change', () => {
  const file = inputVideo.files?.[0];
  if (!file) return;
  if (loadedVideo) {
    URL.revokeObjectURL(loadedVideo.src);
  }
  const video = document.createElement('video');
  video.src = URL.createObjectURL(file);
  video.muted = true;
  video.preload = 'auto';
  loadedVideo = video;

  video.addEventListener('loadeddata', () => {
    btnPrevFrame.disabled = false;
    btnNextFrame.disabled = false;
    drawVideoFrame(video);
  });
  video.addEventListener('seeked', () => drawVideoFrame(video));
});

function drawVideoFrame(video: HTMLVideoElement): void {
  sourceCanvas.width = video.videoWidth;
  sourceCanvas.height = video.videoHeight;
  sourceCtx.drawImage(video, 0, 0);
  hasFrame = true;
  videoTimeEl.textContent = `${video.currentTime.toFixed(2)}s / ${(video.duration || 0).toFixed(1)}s (${video.videoWidth}×${video.videoHeight})`;
  renderFrameOverlay();
  refreshFieldInspection();
}

btnPrevFrame.addEventListener('click', () => {
  if (!loadedVideo) return;
  loadedVideo.currentTime = Math.max(0, loadedVideo.currentTime - 0.5);
});

btnNextFrame.addEventListener('click', () => {
  if (!loadedVideo) return;
  loadedVideo.currentTime = Math.min(loadedVideo.duration || 0, loadedVideo.currentTime + 0.5);
});

// Save / Export / Import / Delete
document.getElementById('btn-save')!.addEventListener('click', () => {
  profile.name = profileNameInput.value.trim() || '1080p-default';
  profile.aspect = profileAspectInput.value.trim() || '16:9';
  profile.testSetDir = `labels/test/${profile.name}`;
  profileStore = upsertProfileInStore(profileStore, profile);
  saveProfileStore(profileStore);
  renderProfileSelect();
  calStatus.textContent = `Saved profile "${profile.name}" (${profile.aspect}, ${profile.templates.length} templates).`;
});

document.getElementById('btn-export')!.addEventListener('click', () => {
  profile.name = profileNameInput.value.trim() || '1080p-default';
  profile.aspect = profileAspectInput.value.trim() || '16:9';
  const blob = new Blob([JSON.stringify(profile, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${profile.name}.profile.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

(document.getElementById('input-import') as HTMLInputElement).addEventListener('change', async (ev) => {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text()) as Partial<Profile>;
    profile = normalizeProfile(parsed);
    profileStore = upsertProfileInStore(profileStore, profile);
    saveProfileStore(profileStore);
    syncProfileToUi();
    calStatus.textContent = `Imported profile "${profile.name}" (${profile.aspect}, ${profile.templates.length} templates).`;
  } catch (err) {
    calStatus.textContent = `Import failed: ${err instanceof Error ? err.message : String(err)}`;
  }
});

document.getElementById('btn-reset-default')!.addEventListener('click', () => {
  profileStore = deleteProfileFromStore(profileStore, profile.name);
  saveProfileStore(profileStore);
  profile =
    profileStore.profiles.find((p) => p.name === profileStore.activeProfileName) ??
    profileStore.profiles[0];
  syncProfileToUi();
  calStatus.textContent = `Active profile is now "${profile.name}".`;
});

syncProfileToUi();
