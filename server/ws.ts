import { WebSocketServer, WebSocket } from 'ws';
import type { FieldName, WsFieldMessage } from '../src/shared/types.ts';

const PORT = Number(process.env.WS_PORT ?? 8787);

const wss = new WebSocketServer({ port: PORT });

/** Cache last known state per field so newly connected overlays hydrate immediately. */
const latestByField = new Map<FieldName, WsFieldMessage>();

wss.on('connection', (socket: WebSocket) => {
  // Send current cached values to newly connected clients (e.g. OBS browser source)
  for (const msg of latestByField.values()) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(msg));
    }
  }

  socket.on('message', (raw) => {
    const text = raw.toString();
    try {
      const parsed = JSON.parse(text) as WsFieldMessage | WsFieldMessage[];
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (item && typeof item.field === 'string') {
          latestByField.set(item.field as FieldName, item);
          const payload = JSON.stringify(item);
          for (const client of wss.clients) {
            if (client !== socket && client.readyState === WebSocket.OPEN) {
              client.send(payload);
            }
          }
        }
      }
    } catch {
      // Ignore malformed messages
    }
  });
});

console.log(`[mlbb-hud-reader] WebSocket relay listening on ws://localhost:${PORT}`);
