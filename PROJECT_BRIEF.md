# PROJECT_BRIEF — mlbb-hud-reader

**GOAL:** A browser app that reads Mobile Legends HUD values from an Android emulator window and sends them to an OBS browser-source overlay. Accuracy matters more than speed: a value that is wrong but accepted is the worst failure. A refused read is acceptable.

**TARGETS** (measured on recorded matches the reader never trained on):
- Wrong but accepted: under 1 in 1,000 field reads
- Refused: under 2% of field reads
- Time per frame for all scheduled fields: under 10 ms median, under 25 ms worst 1%
- Kill change to overlay: under 300 ms for 95% of changes
- Timer and team kills: 10 or more reads per second

**CONSTRAINTS:**
- One emulator, fixed 1920x1080, until Phase 8.
- Chrome or Edge only. Capture with `getDisplayMedia`.
- All frame work happens in a dedicated Web Worker with `OffscreenCanvas`. Never process the full frame: crop the HUD rectangles first.
- No general OCR (no Tesseract). Template matching of digit glyphs first.
- TypeScript + Vite for pages. A small Node script (`ws` package) for the local WebSocket.
- Read pixels from the screen only. Never read or change game memory, inject into the client, automate inputs, or show reads to players during a match.
