import { formatSecondsAsTimer } from '../shared/profile.ts';
import type { FieldName, FieldStatus, WsFieldMessage } from '../shared/types.ts';

const params = new URLSearchParams(window.location.search);
const WS_URL = params.get('ws') || 'ws://localhost:8787';

const root = document.getElementById('overlay-root')!;
root.innerHTML = `
  <div id="scoreboard" class="scoreboard hidden">
    <div id="blueKills" class="team-kills blue field-hidden">0</div>
    <div id="timer" class="timer field-hidden">00:00</div>
    <div id="redKills" class="team-kills red field-hidden">0</div>
  </div>
`;

const scoreboardEl = document.getElementById('scoreboard')!;
const fieldEls: Record<FieldName, HTMLElement> = {
  blueKills: document.getElementById('blueKills')!,
  timer: document.getElementById('timer')!,
  redKills: document.getElementById('redKills')!,
};

interface OverlayFieldState {
  value: number | null;
  status: FieldStatus;
}

const state: Record<FieldName, OverlayFieldState> = {
  timer: { value: null, status: 'hidden' },
  blueKills: { value: null, status: 'hidden' },
  redKills: { value: null, status: 'hidden' },
};

function render(): void {
  let anyVisible = false;

  (['blueKills', 'timer', 'redKills'] as FieldName[]).forEach((field) => {
    const st = state[field];
    const el = fieldEls[field];
    const isVisible = st.value !== null && (st.status === 'ok' || st.status === 'held');

    if (isVisible) {
      anyVisible = true;
      el.textContent = field === 'timer' ? formatSecondsAsTimer(st.value) : String(st.value);
      el.classList.remove('field-hidden');
      el.classList.toggle('field-held', st.status === 'held');
    } else {
      // Hide stale or hidden fields
      el.classList.add('field-hidden');
      el.classList.remove('field-held');
    }
  });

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
