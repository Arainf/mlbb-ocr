import { formatFieldValue } from '../shared/profile.ts';
import {
  FIELD_NAMES,
  type FieldName,
  type FieldStatus,
  type WsFieldMessage,
} from '../shared/types.ts';

const params = new URLSearchParams(window.location.search);
const WS_URL = params.get('ws') || 'ws://localhost:8787';

const root = document.getElementById('overlay-root')!;
root.innerHTML = `
  <div id="scoreboard" class="scoreboard hidden">
    <div class="team-meta">
      <span id="blueLords" class="meta-chip lord field-hidden">L 0</span>
      <span id="blueTurrets" class="meta-chip turret field-hidden">T 0</span>
      <span id="blueGold" class="meta-chip gold field-hidden">0</span>
    </div>
    <div id="blueKills" class="team-kills blue field-hidden">0</div>
    <div id="timer" class="timer field-hidden">00:00</div>
    <div id="redKills" class="team-kills red field-hidden">0</div>
    <div class="team-meta">
      <span id="redGold" class="meta-chip gold field-hidden">0</span>
      <span id="redTurrets" class="meta-chip turret field-hidden">T 0</span>
      <span id="redLords" class="meta-chip lord field-hidden">L 0</span>
    </div>
  </div>
`;

const scoreboardEl = document.getElementById('scoreboard')!;
const fieldEls = {} as Record<FieldName, HTMLElement>;
const state = {} as Record<FieldName, { value: number | null; status: FieldStatus }>;

for (const field of FIELD_NAMES) {
  fieldEls[field] = document.getElementById(field)!;
  state[field] = { value: null, status: 'hidden' };
}

function formatOverlayLabel(field: FieldName, value: number): string {
  if (field === 'blueTurrets' || field === 'redTurrets') return `T ${value}`;
  if (field === 'blueLords' || field === 'redLords') return `L ${value}`;
  return formatFieldValue(field, value);
}

function render(): void {
  let anyVisible = false;

  for (const field of FIELD_NAMES) {
    const st = state[field];
    const el = fieldEls[field];
    const isVisible = st.value !== null && (st.status === 'ok' || st.status === 'held');

    if (isVisible && st.value !== null) {
      anyVisible = true;
      el.textContent = formatOverlayLabel(field, st.value);
      el.classList.remove('field-hidden');
      el.classList.toggle('field-held', st.status === 'held');
    } else {
      el.classList.add('field-hidden');
      el.classList.remove('field-held');
    }
  }

  scoreboardEl.classList.toggle('hidden', !anyVisible);
}

let reconnectDelayMs = 500;

function connect(): void {
  const ws = new WebSocket(WS_URL);

  ws.onopen = () => {
    reconnectDelayMs = 500;
  };

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as WsFieldMessage;
      if (msg.field in state) {
        state[msg.field] = {
          value: msg.value,
          status: msg.status,
        };
        render();
      }
    } catch {
      // Ignore malformed payloads
    }
  };

  ws.onclose = () => {
    window.setTimeout(() => {
      reconnectDelayMs = Math.min(5000, reconnectDelayMs * 1.5);
      connect();
    }, reconnectDelayMs);
  };

  ws.onerror = () => {
    ws.close();
  };
}

connect();
