// Test-only: a line typed at the front and the work filed under it, the way the front files it — what the request-budget
// tests (`request-room`, `start-notes`, `call-room`) build their requests from, written once (R7, and jscpd is a gate),
// and the provider their calls are put to.
import { fileUnder } from './accounting-parent.js';
import type { Store } from '../memory/store.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { ok } from '../core/result.js';
import type { Provider } from '../providers/types.js';

/** A line typed at the front, kept as its request. */
export const typedLine = (store: Store, ref: string): RequestIdentity => {
  const taken = store.takeRequest('/repo', ref, `line ${ref}`);
  if (!taken.ok) throw taken.error;
  return { repo: '/repo', ref, at: taken.value.request.at, origin: 'front' };
};

/** A task filed under `request` in its filing commit (`accounting-parent.ts fileUnder`), as the front files one. */
export const filedUnderRequest = (store: Store, request: RequestIdentity, brief = 'work'): string => {
  const filed = fileUnder(store, () => ok(request), () => store.addTask(brief, 'implement'));
  if (!filed.ok) throw filed.error;
  return filed.value;
};

/** A provider that streams what `stream` gives it and keeps no history of its own: a raw route's or a request's call. */
export const standInProvider = (stream: Provider['stream'], id: Provider['id'] = 'openai'): Provider => ({ id, toolMode: 'dispatch', keepsHistory: false, stream, close: () => Promise.resolve() });
