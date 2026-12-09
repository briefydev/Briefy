// The app's own console (T22, the `console` fact): a React Native app in development talks to Metro, and Metro
// tells whoever listens on its events socket what the app logged — `client_log` events with a level and the
// words. When Metro is up on its port, the hands listen for as long as a goal runs; an error or a warning the
// app printed is a fact for the validator, the way a page's console is. A release build has no Metro, and
// nothing is listened for. Node's own WebSocket client; nothing is installed.
import type { DeviceFact } from './protocol.js';

const METRO = 'http://127.0.0.1:8081';
const EVENTS = 'ws://127.0.0.1:8081/events';
const RUNNING = 'packager-status:running';
const PROBE_MS = 500;

const LEVELS: ReadonlySet<string> = new Set(['error', 'warn']);
const isLog = (raw: unknown): raw is { readonly type: 'client_log'; readonly level: string; readonly data: unknown } => typeof raw === 'object' && raw !== null && 'type' in raw && raw.type === 'client_log' && 'level' in raw && typeof raw.level === 'string' && 'data' in raw;
const words = (data: unknown): string => (Array.isArray(data) ? data : [data]).map((d: unknown) => (typeof d === 'string' ? d : JSON.stringify(d))).join(' ');

/** A Metro event as a console fact, or null for the ones that are not the app's words. */
export const metroFact = (raw: unknown): DeviceFact | null => {
  if (!isLog(raw) || !LEVELS.has(raw.level)) return null;
  return { kind: 'console', data: { level: raw.level === 'error' ? 'error' : 'warn', text: words(raw.data) } };
};

/** Whether Metro answers on its port right now. */
const metroUp = async (): Promise<boolean> => {
  try {
    const res = await fetch(`${METRO}/status`, { signal: AbortSignal.timeout(PROBE_MS) });
    return res.ok && (await res.text()).includes(RUNNING);
  } catch {
    return false;
  }
};

/** Listening on Metro's events for the app's console, when Metro is up; `off` stops it. */
export const listenMetro = async (push: (f: DeviceFact) => void): Promise<() => void> => {
  if (!(await metroUp())) return () => undefined;
  const socket = new WebSocket(EVENTS);
  socket.addEventListener('message', (m: MessageEvent) => {
    try {
      const fact = metroFact(JSON.parse(typeof m.data === 'string' ? m.data : ''));
      if (fact !== null) push(fact);
    } catch {
      // not an event
    }
  });
  socket.addEventListener('error', () => undefined);
  return () => { socket.close(); };
};
