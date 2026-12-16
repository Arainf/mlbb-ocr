import { formatFieldValue, formatKdaValue, loadProfileFromStorage } from '../shared/profile.ts';
import {
  FIELD_NAMES,
  FIELD_READ_RATES_HZ,
  PLAYER_COUNT,
  REGION_NAMES,
  type CropPreviewPayload,
  type FrameTelemetry,
  type Profile,
  type RegionName,
  type WsFieldMessage,
} from '../shared/types.ts';

declare global {
  interface Window {
    MediaStreamTrackProcessor?: new (init: { track: MediaStreamTrack }) => {
      readable: ReadableStream<VideoFrame>;
    };
  }
}

const WS_URL = 'ws://localhost:8787';

const app = document.getElementById('app')!;
app.innerHTML = `
  <section class="panel">
    <div class="row" style="justify-content: space-between;">
      <div class="row">
        <button id="btn-start" class="primary">Start Capture</button>
        <button id="btn-stop" disabled>Stop</button>
        <button id="btn-record" disabled>Record .webm</button>
        <button id="btn-reset">Reset Match State</button>
        <button id="btn-reload-profile">Reload Profile</button>
        <label class="btn" style="display:inline-flex; align-items:center;">
          Load glyphs.onnx
          <input id="input-onnx" type="file" accept=".onnx" style="display:none;" />
        </label>
      </div>
      <div class="row">
        <span id="capture-mode" class="badge">Idle</span>
        <span id="onnx-badge" class="badge">Templates</span>
        <span id="lock-badge" class="pill held">Lock: —</span>
        <span id="ws-status" class="pill held">WS: Disconnected</span>
        <span id="hud-status" class="pill held">HUD: —</span>
      </div>
    </div>
    <p id="status-msg" class="muted" style="margin: 10px 0 0 0;"></p>
  </section>

  <section class="panel">
    <h2>Worker Telemetry (Last 300 Frames)</h2>
    <div class="grid-4">
      <div class="stat-box">
        <div class="stat-label">Frames / sec</div>
        <div id="stat-fps" class="stat-value">0.0</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Resolution</div>
        <div id="stat-res" class="stat-value">—</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Worker ms (Median / P99)</div>
        <div id="stat-ms" class="stat-value">0.0 / 0.0</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Dropped / Anchor Sim</div>
        <div id="stat-drop" class="stat-value">0 / —</div>
      </div>
    </div>
  </section>

  <section class="panel">
    <h2>Live Crop Previews (4× Nearest-Neighbour)</h2>
    <div class="grid-4" id="preview-grid">
      ${REGION_NAMES.map(
        (name) => `
        <div class="stat-box">
          <div class="stat-label" style="margin-bottom: 6px;">${name}</div>
          <canvas id="preview-${name}" class="preview-canvas pixelated" width="120" height="48"></canvas>
        </div>
      `,
      ).join('')}
    </div>
  </section>

  <section class="panel">
    <h2>Field Reads &amp; Validated Output</h2>
    <table>
      <thead>
        <tr>
          <th>Field</th>
          <th>Rate</th>
          <th>Raw</th>
          <th>Parsed</th>
          <th>Validated</th>
          <th>Status</th>
          <th>Confidence</th>
          <th>Read ms</th>
        </tr>
      </thead>
      <tbody>
        ${FIELD_NAMES.map(
          (f) => `
          <tr>
            <td><strong>${f}</strong></td>
            <td class="muted">${FIELD_READ_RATES_HZ[f]}/s</td>
            <td id="raw-${f}">—</td>
            <td id="parsed-${f}">—</td>
            <td id="val-${f}" style="font-weight: 700;">—</td>
            <td id="st-${f}"><span class="pill held">—</span></td>
            <td id="conf-${f}">0.000</td>
            <td id="ms-${f}">0.00</td>
          </tr>
        `,
        ).join('')}
      </tbody>
    </table>
  </section>

  <section class="panel">
    <div class="row" style="justify-content: space-between; margin-bottom: 10px;">
      <h2 style="margin:0;">Players (KDA 2/frame Round-Robin, Level 1/s)</h2>
      <div class="row" id="crosscheck-badges">
        <span id="cc-bk" class="pill ok">Blue K=Team</span>
        <span id="cc-rk" class="pill ok">Red K=Team</span>
        <span id="cc-bd" class="pill ok">Blue D≥Opp</span>
        <span id="cc-rd" class="pill ok">Red D≥Opp</span>
      </div>
    </div>
    <table>
      <thead>
        <tr>
          <th>Player</th>
          <th>KDA</th>
          <th>KDA Status</th>
          <th>Level</th>
          <th>Level Status</th>
        </tr>
      </thead>
      <tbody>
        ${Array.from({ length: PLAYER_COUNT }, (_, i) => {
          const label = i < 5 ? `Blue ${i + 1}` : `Red ${i - 4}`;
          return `
            <tr>
              <td><strong>${label}</strong></td>
              <td id="p-kda-${i}">—</td>
              <td id="p-kda-st-${i}"><span class="pill held">—</span></td>
              <td id="p-lvl-${i}">—</td>
              <td id="p-lvl-st-${i}"><span class="pill held">—</span></td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  </section>
`;

const btnStart = document.getElementById('btn-start') as HTMLButtonElement;
const btnStop = document.getElementById('btn-stop') as HTMLButtonElement;
const btnRecord = document.getElementById('btn-record') as HTMLButtonElement;
const btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
const btnReloadProfile = document.getElementById('btn-reload-profile') as HTMLButtonElement;
const captureModeEl = document.getElementById('capture-mode')!;
const wsStatusEl = document.getElementById('ws-status')!;
const hudStatusEl = document.getElementById('hud-status')!;
const statusMsgEl = document.getElementById('status-msg')!;

const statFps = document.getElementById('stat-fps')!;
const statRes = document.getElementById('stat-res')!;
const statMs = document.getElementById('stat-ms')!;
const statDrop = document.getElementById('stat-drop')!;

let profile: Profile = loadProfileFromStorage();
let stream: MediaStream | null = null;
let worker: Worker | null = null;
let fallbackVideo: HTMLVideoElement | null = null;
let fallbackRunning = false;
let mediaRecorder: MediaRecorder | null = null;
let recordedChunks: Blob[] = [];
let ws: WebSocket | null = null;
let wsReconnectTimer: number | null = null;

const onnxBadgeEl = document.getElementById('onnx-badge')!;

function ensureWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('../worker/reader.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as
        | { type: 'telemetry'; telemetry: FrameTelemetry }
        | { type: 'onnxStatus'; loaded: boolean; message: string }
        | { type: 'error'; message: string };
      if (msg.type === 'telemetry') {
        renderTelemetry(msg.telemetry);
        sendWsUpdates(msg.telemetry.wsUpdates);
      } else if (msg.type === 'onnxStatus') {
        onnxBadgeEl.textContent = msg.loaded ? 'ONNX WASM' : 'Templates';
        statusMsgEl.textContent = msg.message;
      } else if (msg.type === 'error') {
        statusMsgEl.textContent = `Worker error: ${msg.message}`;
      }
    };
    worker.postMessage({ type: 'init', profile, previews: true });
  }
  return worker;
}

(document.getElementById('input-onnx') as HTMLInputElement).addEventListener('change', async (ev) => {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const w = ensureWorker();
  const buffer = await file.arrayBuffer();
  w.postMessage({ type: 'loadOnnx', buffer }, [buffer]);
  statusMsgEl.textContent = `Loading ${file.name} into worker (WASM)...`;
});

function connectWs(): void {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  try {
    ws = new WebSocket(WS_URL);
    ws.onopen = () => {
      wsStatusEl.textContent = 'WS: Connected';
      wsStatusEl.className = 'pill ok';
    };
    ws.onclose = () => {
      wsStatusEl.textContent = 'WS: Disconnected';
      wsStatusEl.className = 'pill held';
      scheduleWsReconnect();
    };
    ws.onerror = () => {
      ws?.close();
    };
  } catch {
    scheduleWsReconnect();
  }
}

function scheduleWsReconnect(): void {
  if (wsReconnectTimer !== null) return;
  wsReconnectTimer = window.setTimeout(() => {
    wsReconnectTimer = null;
    connectWs();
  }, 2000);
}

function sendWsUpdates(updates: WsFieldMessage[]): void {
  if (!updates.length || !ws || ws.readyState !== WebSocket.OPEN) return;
  for (const u of updates) {
    ws.send(JSON.stringify(u));
  }
}

function renderPreview(name: RegionName, payload: CropPreviewPayload): void {
  const canvas = document.getElementById(`preview-${name}`) as HTMLCanvasElement | null;
  if (!canvas) return;
  const scale = 4;
  const targetW = payload.width * scale;
  const targetH = payload.height * scale;
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const off = new OffscreenCanvas(payload.width, payload.height);
  const octx = off.getContext('2d');
  if (!octx) return;
  const imgData = new ImageData(
    new Uint8ClampedArray(payload.rgba),
    payload.width,
    payload.height,
  );
  octx.putImageData(imgData, 0, 0);

  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, targetW, targetH);
  ctx.drawImage(off, 0, 0, targetW, targetH);
}

function renderTelemetry(t: FrameTelemetry): void {
  statFps.textContent = t.fps.toFixed(1);
  statRes.textContent = `${t.width}×${t.height}`;
  statMs.textContent = `${t.medianMs.toFixed(2)} / ${t.p99Ms.toFixed(2)}`;
  statDrop.textContent = `${t.droppedFrames} / ${(t.anchorSimilarity * 100).toFixed(0)}%`;

  hudStatusEl.textContent = t.hudVisible ? 'HUD: Visible' : 'HUD: Hidden';
  hudStatusEl.className = t.hudVisible ? 'pill ok' : 'pill hidden';

  const lockEl = document.getElementById('lock-badge');
  if (lockEl) {
    if (t.anchorLockState === 'locked') {
      lockEl.textContent = `Locked (${t.anchorTransform.scale.toFixed(2)}×)`;
      lockEl.className = 'pill ok';
    } else if (t.anchorLockState === 'disabled') {
      lockEl.textContent = 'Lock: No Ref';
      lockEl.className = 'pill held';
    } else {
      lockEl.textContent = `Lock: ${t.anchorLockState}`;
      lockEl.className = 'pill err';
    }
  }

  if (t.previews) {
    for (const region of REGION_NAMES) {
      const p = t.previews[region];
      if (p) renderPreview(region, p);
    }
  }

  for (const field of FIELD_NAMES) {
    const r = t.reads[field];
    const v = t.validated[field];
    document.getElementById(`raw-${field}`)!.textContent = r.raw || '—';
    document.getElementById(`parsed-${field}`)!.textContent = formatFieldValue(field, r.value);
    document.getElementById(`val-${field}`)!.textContent = formatFieldValue(field, v.value);
    document.getElementById(`st-${field}`)!.innerHTML = `<span class="pill ${v.status}">${v.status}</span>`;
    document.getElementById(`conf-${field}`)!.textContent = r.confidence.toFixed(3);
    document.getElementById(`ms-${field}`)!.textContent = `${r.ms.toFixed(2)}${r.skipped ? ' (cached)' : ''}`;
  }

  onnxBadgeEl.textContent = t.onnxLoaded ? 'ONNX WASM' : 'Templates';

  const setCc = (id: string, ok: boolean) => {
    const el = document.getElementById(id);
    if (el) el.className = ok ? 'pill ok' : 'pill err';
  };
  setCc('cc-bk', t.crossChecks.blueKillsMatch);
  setCc('cc-rk', t.crossChecks.redKillsMatch);
  setCc('cc-bd', t.crossChecks.blueDeathsValid);
  setCc('cc-rd', t.crossChecks.redDeathsValid);

  for (const p of t.players) {
    document.getElementById(`p-kda-${p.index}`)!.textContent = formatKdaValue(p.kda);
    document.getElementById(`p-kda-st-${p.index}`)!.innerHTML = `<span class="pill ${p.kdaStatus}">${p.kdaStatus}</span>`;
    document.getElementById(`p-lvl-${p.index}`)!.textContent = p.level !== null ? String(p.level) : '—';
    document.getElementById(`p-lvl-st-${p.index}`)!.innerHTML = `<span class="pill ${p.levelStatus}">${p.levelStatus}</span>`;
  }
}

async function startCapture(): Promise<void> {
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 60 },
      audio: false,
    });
  } catch (err) {
    statusMsgEl.textContent = `Capture cancelled: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }

  const track = stream.getVideoTracks()[0];
  if (!track) {
    statusMsgEl.textContent = 'No video track available.';
    return;
  }

  const w = ensureWorker();
  profile = loadProfileFromStorage();
  w.postMessage({ type: 'profile', profile });

  track.addEventListener('ended', () => stopCapture());

  btnStart.disabled = true;
  btnStop.disabled = false;
  btnRecord.disabled = false;

  if (typeof window.MediaStreamTrackProcessor === 'function') {
    captureModeEl.textContent = 'TrackProcessor → Worker';
    const processor = new window.MediaStreamTrackProcessor({ track });
    const readable = processor.readable;
    w.postMessage({ type: 'stream', readable }, [readable as unknown as Transferable]);
    statusMsgEl.textContent = `Capturing with profile "${profile.name}" (${profile.templates.length} templates).`;
  } else {
    captureModeEl.textContent = 'rVFC → ImageBitmap Fallback';
    startFallbackCapture(stream, w);
    statusMsgEl.textContent = `Capturing via rVFC fallback with profile "${profile.name}".`;
  }
}

function startFallbackCapture(mediaStream: MediaStream, w: Worker): void {
  const video = document.createElement('video');
  video.srcObject = mediaStream;
  video.muted = true;
  video.playsInline = true;
  fallbackVideo = video;
  fallbackRunning = true;

  const tick = async (_now: number, meta: VideoFrameCallbackMetadata) => {
    if (!fallbackRunning || !fallbackVideo) return;
    try {
      const bitmap = await createImageBitmap(fallbackVideo);
      w.postMessage({ type: 'bitmap', bitmap, t: meta.mediaTime * 1000 || performance.now() }, [
        bitmap,
      ]);
    } catch {
      // Ignore transient frame errors during teardown
    }
    if (fallbackRunning && fallbackVideo) {
      fallbackVideo.requestVideoFrameCallback(tick);
    }
  };

  void video.play().then(() => {
    if (fallbackRunning && 'requestVideoFrameCallback' in video) {
      video.requestVideoFrameCallback(tick);
    }
  });
}

function stopCapture(): void {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  }
  fallbackRunning = false;
  if (fallbackVideo) {
    fallbackVideo.srcObject = null;
    fallbackVideo = null;
  }
  if (worker) {
    worker.postMessage({ type: 'stop' });
  }
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
    stream = null;
  }
  btnStart.disabled = false;
  btnStop.disabled = true;
  btnRecord.disabled = true;
  btnRecord.textContent = 'Record .webm';
  btnRecord.classList.remove('danger');
  captureModeEl.textContent = 'Idle';
  statusMsgEl.textContent = 'Capture stopped.';
}

function toggleRecord(): void {
  if (!stream) return;
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    btnRecord.textContent = 'Record .webm';
    btnRecord.classList.remove('danger');
    return;
  }

  recordedChunks = [];
  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm';

  mediaRecorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 6_000_000,
  });

  mediaRecorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) recordedChunks.push(ev.data);
  };

  mediaRecorder.onstop = () => {
    const blob = new Blob(recordedChunks, { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    a.href = url;
    a.download = `mlbb-match-${stamp}.webm`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    statusMsgEl.textContent = `Saved recording (${(blob.size / (1024 * 1024)).toFixed(1)} MB).`;
  };

  mediaRecorder.start(1000);
  btnRecord.textContent = 'Stop Recording';
  btnRecord.classList.add('danger');
  statusMsgEl.textContent = 'Recording stream to .webm...';
}

btnStart.addEventListener('click', () => void startCapture());
btnStop.addEventListener('click', () => stopCapture());
btnRecord.addEventListener('click', () => toggleRecord());
btnReset.addEventListener('click', () => {
  worker?.postMessage({ type: 'reset' });
  statusMsgEl.textContent = 'Match state reset.';
});
btnReloadProfile.addEventListener('click', () => {
  profile = loadProfileFromStorage();
  worker?.postMessage({ type: 'profile', profile });
  statusMsgEl.textContent = `Reloaded profile "${profile.name}" (${profile.templates.length} templates).`;
});

connectWs();
