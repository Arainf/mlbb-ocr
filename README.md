# MLBB HUD Reader (`mlbb-hud-reader`)

A browser-based Mobile Legends: Bang Bang HUD reader that captures an Android emulator window (`1920x1080`) via `getDisplayMedia`, processes cropped HUD rectangles inside a dedicated Web Worker with `OffscreenCanvas`, reads digits via template matching, validates readings against game rules, and relays updates over a local WebSocket to a transparent OBS browser-source overlay.

See [`PROJECT_BRIEF.md`](./PROJECT_BRIEF.md) for goals, accuracy/latency targets, and constraints.

## Quick Start

```bash
npm install
npm run server   # Starts local WebSocket relay on ws://localhost:8787
npm run dev      # Starts Vite dev server on http://localhost:5173
```

Pages:
- `/capture` — Live emulator window capture, `.webm` recording, 4x crop previews, reader debug panel, and WebSocket relay publisher
- `/calibrate` — Draw crop rectangles (`timer`, `blueKills`, `redKills`, `anchor`), capture anchor reference, tune colour thresholds, and build glyph templates
- `/overlay` — Transparent OBS browser-source overlay (`http://localhost:5173/overlay`)
- `/harness` — Match labelling tool (`.jsonl` export) and full-speed offline accuracy/latency test harness

Run unit tests:
```bash
npm test
```

Run CLI harness on a recorded match (requires `ffmpeg` on PATH):
```bash
npm run harness -- <video.webm> <labels.jsonl> --profile <profile.json>
```

Export 24×24 glyph crops for Google Colab training (Phase 7):
```bash
npm run export-glyphs -- <video.webm> <matchId> --profile <profile.json>
```

## Build Phases

- **Phase 0: Project brief and skeleton** — `PROJECT_BRIEF.md`, Vite + TypeScript multi-page app (`/capture`, `/calibrate`, `/overlay`, `/harness`), `/server/ws.ts`, Vitest.
- **Phase 1: Capture frames into a worker** — `getDisplayMedia`, `MediaStreamTrackProcessor` (with `requestVideoFrameCallback` + `ImageBitmap` fallback), Web Worker frame closing & drop-when-behind, FPS/latency stats, `.webm` `MediaRecorder`.
- **Phase 2: Calibration and crop profile** — `/calibrate` rectangle editor, fractional profile JSON (`localStorage` + import/export), 4x nearest-neighbour previews, cropped-only `OffscreenCanvas` extraction, anchor visibility check.
- **Phase 3: Template reader** — Colour thresholding, connected components (kills) + fixed 5-cell split (timer `MM:SS`), `16x24` binary normalisation, normalised pixel agreement matching (`0-9`, `:`), confidence margin, hash-based unchanged skip, `/calibrate` Template tool.
- **Phase 4: Validation and OBS overlay** — Monotonic timer & kills validation rules, 2-frame consensus / high-confidence fast path, `held` / `stale` (>5 s) lifecycle, HUD-hidden pause, `ws://localhost:8787` relay server, transparent `/overlay` with auto-reconnect.
- **Phase 5: Labels and test harness** — 0.5 s stepping labelling tool with keyboard workflow and timer/kills auto-label (`labels/<matchId>.jsonl`), full-speed browser harness + CLI harness (`npm run harness`), train/test split by match (`labels/test/`).
- **Phase 6: Gold, turrets and lords** — Team gold (`k`/`.`), turrets, and lords with per-field read-rate scheduling (kills 10/s, gold & timer 4/s, turrets & lords 1/s), upper bounds, and configurable `goldIsEarned` monotonicity.
- **Phase 7: Player KDA and level** — 10-player KDA (2 players/frame round-robin, strict `/` split) and level (1/s, 1–15), team cross-checks, Colab glyph dataset exporter (`npm run export-glyphs`), and batched `onnxruntime-web` WASM `glyphs.onnx` support.
- **Phase 8: Other resolutions and devices** — Multi-profile store grouped by aspect ratio (per-profile templates, model metadata, and `labels/test/<profile>` test set), session-start multi-scale anchor lock, and periodic drift recheck with automatic recalibration.
