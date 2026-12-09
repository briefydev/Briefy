// Native app-server's private authenticated control transport; subscription credentials never pass through here.
// Bun's installed WebSocket accepts handshake headers; keep that narrow ABI here, outside the common RPC router.
import { connectCodex, type AppServer } from './codex-app.js';
import { err, ok, type Result } from '../core/result.js';

type SocketConstructor = new(url: string, options: { readonly headers: Readonly<Record<string, string>> }) => WebSocket;
const Socket = WebSocket as unknown as SocketConstructor;
const CONNECT_MS = 3000;
const REQUEST_MS = 20000;
type Connected = { readonly server: AppServer; readonly close: () => void; readonly initialized: () => void };

export const codexSocket = (url: string, capability: string): Promise<Result<Connected, string>> => new Promise((resolve) => {
  const socket = new Socket(url, { headers: { authorization: `Bearer ${capability}` } });
  const timeout = setTimeout(() => { socket.close(); resolve(err('Briefy’s Codex owner did not answer; restart Briefy and retry.')); }, CONNECT_MS);
  socket.addEventListener('error', () => {
    clearTimeout(timeout);
    resolve(err('Briefy’s Codex owner connection failed; restart Briefy and retry.'));
  }, { once: true });
  socket.addEventListener('open', () => {
    clearTimeout(timeout);
    const server = connectCodex({
      send: (message) => { socket.send(JSON.stringify(message)); },
      receive: (line, gone) => {
        socket.addEventListener('message', (e) => { line(String(e.data)); });
        socket.addEventListener('close', () => { gone('Briefy’s Codex owner stopped; retry to resume your task.'); });
        socket.addEventListener('error', () => { socket.close(); });
      },
    }, () => { socket.close(); }, REQUEST_MS);
    resolve(ok({ server, close: () => { socket.close(); }, initialized: () => { socket.send(JSON.stringify({ method: 'initialized' })); } }));
  }, { once: true });
});
