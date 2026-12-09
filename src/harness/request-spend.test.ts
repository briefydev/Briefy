// What one request has spent (`request-spend.ts`): every task bound to it and every call it made with no task, each
// ledger row once, a cache read at the table's typical weight; and what is not known yet, said rather than read as zero.
import { describe, expect, it } from 'vitest';
import { ok, type Result } from '../core/result.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Store } from '../memory/store.js';
import { collectText } from '../providers/stream.js';
import type { ChatRequest, Provider } from '../providers/types.js';
import { fileChild, fileUnder } from './accounting-parent.js';
import { freshStore } from './fixture.js';
import { invocationProvider } from './invocation-stream.js';
import { requestLines } from './request-spend.js';

const got = <T>(r: Result<T, unknown>): T => {
  if (r.ok) return r.value;
  throw new Error(String(r.error));
};
/** Each case on a store of its own, closed whatever the case does. */
const withStore = async (run: (store: Store) => void | Promise<void>): Promise<void> => {
  const store = freshStore();
  try { await run(store); } finally { store.close(); }
};
const lineOf = (store: Store, ref: string): RequestIdentity => {
  const taken = got(store.takeRequest('/repo', ref, `line ${ref}`));
  return { repo: '/repo', ref, at: taken.request.at, origin: 'front' };
};
const filedUnder = (store: Store, line: RequestIdentity): string => got(fileUnder(store, () => ok(line), () => store.addTask('work', 'implement')));
const spent = (store: Store, taskId: string, tokens: { readonly input: number; readonly cacheRead?: number; readonly cacheKnown?: false }): void => {
  got(store.addUsage({ taskId, workerId: `worker-${taskId}`, path: 'worker', role: 'builder', input: tokens.input, output: 0, cacheRead: tokens.cacheRead ?? 0, cacheWrite: 0, costUsd: 0, ...(tokens.cacheKnown === undefined ? {} : { cacheKnown: tokens.cacheKnown }) }));
};
/** A call the request made with no task — the chat's turn, an aside — booked through the real invocation path. */
const called = async (store: Store, parent: RequestIdentity, input: number): Promise<void> => {
  const provider: Provider = { id: 'openai', toolMode: 'none', keepsHistory: false, async *stream() { await Promise.resolve(); yield { type: 'done', usage: { input, output: 0, cacheRead: 0, cacheWrite: 0 }, finish: 'stop', providerTtftMs: 0 }; }, close: () => Promise.resolve() };
  const asked: ChatRequest = { model: 'test', prefix: '', messages: [{ role: 'user', content: 'what is running?' }], tools: [], maxOutputTokens: 10, effort: 'none' };
  got(await collectText(invocationProvider(provider, { store, parent, dispatchId: null, taskId: null, goalId: null, workerId: 'front', path: 'test', role: 'event', model: 'test' }), asked, new AbortController().signal));
};

describe('what one request has spent', () => {
  it('counts every task of the request and its own calls once each, a cache read at a tenth, and no other request', () => withStore(async (store) => {
    const line = lineOf(store, 'line-1'), root = filedUnder(store, line);
    const review = got(fileChild(store, { id: root }, () => store.addTask('review it', 'review')));
    const other = filedUnder(store, lineOf(store, 'line-2'));
    spent(store, root, { input: 1_000_000 });
    // 2M read from cache weighs 0.2M; the 100k uncached input is inside that read on the inclusive count.
    spent(store, review, { input: 100_000, cacheRead: 2_000_000 });
    spent(store, other, { input: 9_000_000 });
    await called(store, line, 300_000);
    expect(requestLines(store, { kind: 'task', id: review })).toEqual(['its request so far: 1.5M weighted tokens over 2 tasks and the calls made for it']);
    expect(requestLines(store, { kind: 'task', id: other })).toEqual(['its request so far: 9.0M weighted tokens over 1 task and the calls made for it']);
  }));

  it('says what it cannot know yet: a call with no usage back, a turn with no cache counts', () => withStore((store) => {
    const line = lineOf(store, 'line-1'), root = filedUnder(store, line);
    spent(store, root, { input: 400_000, cacheKnown: false });
    got(store.beginInvocation({ id: 'call-1', parent: line, dispatchId: null, requestHash: 'asked', taskId: null, goalId: null, workerId: 'front', path: 'test', role: 'event', model: 'test' }));
    expect(requestLines(store, { kind: 'task', id: root })).toEqual(['its request so far: 400k weighted tokens over 1 task and the calls made for it · not all known: 1 call not settled; 1 turn with no cache counts']);
  }));

  it('says nothing for work filed before requests were recorded', () => withStore((store) => {
    const old = got(store.addTask('older work', 'implement'));
    spent(store, old, { input: 1_000_000 });
    expect(requestLines(store, { kind: 'task', id: old })).toEqual([]);
  }));
});
