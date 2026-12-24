// Test-only: a line typed at the front, kept the way the front keeps it — what the
// request tests build their requests from, written once (R7, and jscpd is a gate), and the provider their calls are put to.
import type { Store } from '../memory/store.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Provider, StreamEvent } from '../providers/types.js';
import { emptyReport } from '../workers/report.js';

/** A line typed at the front, kept as its request. */
export const typedLine = (store: Store, ref: string): RequestIdentity => {
  const taken = store.takeRequest('/repo', ref, `line ${ref}`);
  if (!taken.ok) throw taken.error;
  return { repo: '/repo', ref, at: taken.value.request.at, origin: 'front' };
};

/** A provider that streams what `stream` gives it and keeps no history of its own: a raw route's or a request's call. */
export const standInProvider = (stream: Provider['stream'], id: Provider['id'] = 'openai'): Provider => ({ id, toolMode: 'dispatch', keepsHistory: false, stream, close: () => Promise.resolve() });

/** A model that makes `calls`, one a round, then reports: what each answered goes to `answers`. */
export const callsThenReport = (calls: readonly { readonly name: string; readonly input: unknown }[], answers: string[]): Provider => {
  let round = 0;
  return standInProvider(async function* (request): AsyncGenerator<StreamEvent> {
    const last = request.messages.at(-1), call = calls[round];
    if (last?.role === 'tool') answers.push(last.output);
    round += 1;
    yield await Promise.resolve<StreamEvent>({ type: 'tool_call', call: { id: `c${String(round)}`, ...(call ?? { name: 'report', input: emptyReport() }) } });
    yield { type: 'done', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, finish: 'tool', providerTtftMs: null };
  });
};
/** …that runs `commands` in the worker's shell. */
export const commandsThenReport = (commands: readonly string[], answers: string[]): Provider => callsThenReport(commands.map((command) => ({ name: 'bash', input: { command } })), answers);
