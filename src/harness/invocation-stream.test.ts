import { describe, expect, it, vi } from 'vitest';
import { err } from '../core/result.js';
import type { InvocationStart } from '../memory/invocation-usage.js';
import { EMPTY_USAGE, type ChatRequest, type Provider, type StreamEvent, type Usage } from '../providers/types.js';
import { freshStore } from './fixture.js';
import { invocationProvider, invocationStream } from './invocation-stream.js';
import { spend } from './aside.js';

const usage = { input: 12, output: 4, cacheRead: 2, cacheWrite: 0 };
const done: StreamEvent = { type: 'done', usage, finish: 'stop', providerTtftMs: 0 };
const request: ChatRequest = { model: 'test', prefix: '', messages: [{ role: 'user', content: 'words' }], tools: [], maxOutputTokens: 20, effort: 'none' };
const setup = () => {
  const store = freshStore(), saved = store.takeRequest('/repo', 'root', 'words');
  if (!saved.ok) throw saved.error;
  const start: InvocationStart = { id: 'call', parent: { repo: '/repo', ref: 'root', at: saved.value.request.at }, dispatchId: null, requestHash: 'hash', taskId: null, goalId: null, workerId: 'front', path: 'fake', role: 'front', model: 'test' };
  return { store, start };
};
const RETRY_UNCOUNTED = 'provider retry has no proven aggregate usage coverage', SDK_UNCOVERED = 'SDK transport retried or redirected; aggregate usage is unknown', RESERVED = 500;
const retry = (attempt: number | null): StreamEvent => ({ type: 'retry', attempt, of: 9, inMs: 0, reason: 'offline' });
const providerOf = (events: readonly StreamEvent[]): Provider => ({ id: 'openai', toolMode: 'none', keepsHistory: false, async *stream() { await Promise.resolve(); yield* events; }, close: () => Promise.resolve() });
const collected = async (events: AsyncIterable<StreamEvent>): Promise<readonly StreamEvent[]> => { const rows: StreamEvent[] = []; for await (const event of events) rows.push(event); return rows; };

/** A call that reserved on its own row, having heard `events` to its end: the store it is kept in, and its start. */
const reservedCallHeard = async (events: readonly StreamEvent[]): Promise<ReturnType<typeof setup>> => {
  const made = setup(), reserving = { ...made, reserve: () => RESERVED };
  await collected(invocationStream(providerOf(events), request, reserving));
  return made;
};
/** What holds admission in a store now, each as the words it is held in. */
const holdingAdmission = (store: ReturnType<typeof freshStore>): readonly string[] => {
  const held = store.invocationIssues({ allowReservedPending: true });
  return held.ok ? held.value : [held.error.message];
};

/** One ledger booking retains the original observation, even when later stream outcomes differ. */
const expectOriginalBooking = (store: ReturnType<typeof freshStore>): void => {
  expect(store.usage({})).toMatchObject({ ok: true, value: [expect.objectContaining(usage)] });
};
const expectUnresolvedInvocation = (store: ReturnType<typeof freshStore>, filter: Parameters<typeof store.invocationIssues>[0]): void => {
  expect(store.invocationIssues(filter)).toMatchObject({ ok: true, value: [expect.any(String)] });
};

describe('durable invocation accounting', () => {
  it('starts no provider after failed intent persistence', async () => {
    const { store, start } = setup(), provider = providerOf([done]);
    const stream = vi.spyOn(provider, 'stream');
    const refused = { ...store, beginInvocation: () => err(new Error('commit refused')) };
    expect(await collected(invocationStream(provider, request, { store: refused, start }))).toEqual([{ type: 'error', message: 'commit refused' }]);
    expect(stream).not.toHaveBeenCalled();
    store.close();
  });

  it('counts a turn no model answered under the model its tokens are said to be of', async () => {
    const { store, start } = setup();
    await collected(invocationStream(providerOf([{ ...done, requests: 0, usageObservation: { usage, completeness: 'complete', terminal: true, model: 'opus' } }]), request, { store, start }));
    expect(store.usage({})).toMatchObject({ ok: true, value: [{ ...usage, model: 'opus' }] });
    store.close();
  });

  it('retains known usage when an error follows done and never books twice', async () => {
    const { store, start } = setup();
    await collected(invocationStream(providerOf([done, { type: 'error', message: 'late failure' }]), request, { store, start }));
    expectOriginalBooking(store);
    expect(store.invocation(start.id)).toMatchObject({ ok: true, value: { usageState: 'complete', terminal: true, consumerOutcome: 'error' } });
    expect(store.observeInvocation(start.id, { usage, completeness: 'complete', terminal: true })).toMatchObject({ ok: true });
    expectOriginalBooking(store);
    store.close();
  });

  it.each([{ events: [] }, { events: [{ ...done, usage: EMPTY_USAGE, usageKnown: false }] }] satisfies readonly { readonly events: readonly StreamEvent[] }[])('keeps absent totals incomplete, never measured zero: %j', async ({ events }) => {
    const { store, start } = setup();
    await collected(invocationStream(providerOf(events), request, { store, start }));
    expect(store.invocation(start.id)).toMatchObject({ ok: true, value: { usageState: 'incomplete', usage: null, ledgerId: null } });
    expect(store.usage({})).toEqual({ ok: true, value: [] });
    store.close();
  });

  it('retains partial observations when the stream throws', async () => {
    const { store, start } = setup();
    const provider: Provider = { ...providerOf([]), async *stream() { await Promise.resolve(); yield { type: 'alive', usageObservation: { usage, completeness: 'partial' } }; throw new Error('disconnected'); } };
    const events = await collected(invocationStream(provider, request, { store, start }));
    expect(events.at(-1)).toMatchObject({ type: 'error' });
    expectOriginalBooking(store);
    expect(store.invocation(start.id)).toMatchObject({ ok: true, value: { usageState: 'incomplete', terminal: false } });
    store.close();
  });

  it('holds the price of the searches a turn may still make, and once ended the price of those it made', async () => {
    const { store, start } = setup(), search = { most: 10, used: 4, made: 0, sent: null, off: false };
    const cost = (u: Usage): number => (u.searches ?? 0) / 100;
    const heldUsd = (): number | null | undefined => { const calls = store.reservedCalls(start.parent); return calls.ok ? calls.value[0]?.usd : undefined; };
    let during: number | null | undefined;
    const provider: Provider = { ...providerOf([]), async *stream() {
      await Promise.resolve();
      during = heldUsd();
      search.made = 2;
      yield { type: 'calling', id: 's2', name: 'web', input: {}, lines: 0, usageObservation: { usage: { ...usage, searches: 2 }, completeness: 'partial' } };
      throw new Error('disconnected');
    } };
    await collected(invocationStream(provider, { ...request, search }, { store, start, cost, reserve: () => 100 }));
    expect([during, heldUsd()]).toEqual([0.06, 0.02]);
    expect(store.usage({})).toMatchObject({ ok: true, value: [{ costUsd: 0.02 }] });
    store.close();
  });

  it('does not forward failed done or later tool events when observation persistence fails', async () => {
    const { store, start } = setup();
    let closed = 0;
    const provider: Provider = { ...providerOf([]), async *stream() { await Promise.resolve(); try { yield done; yield { type: 'tool_call', call: { id: 'tool', name: 'delegate', input: {} } }; } finally { closed += 1; } } };
    const failed = { ...store, observeInvocation: () => err(new Error('usage write failed')) };
    const events: StreamEvent[] = [];
    for await (const event of invocationStream(provider, request, { store: failed, start })) { events.push(event); if (event.type === 'done') break; }
    expect(events).toEqual([{ type: 'error', message: 'invocation accounting: usage write failed' }]);
    expect(closed).toBe(1);
    expect(store.invocation(start.id)).toMatchObject({ ok: true, value: { usageState: 'incomplete' } });
    store.close();
  });

  it('refuses conflicting done snapshots before forwarding the conflicting frame', async () => {
    const { store, start } = setup();
    const events = await collected(invocationStream(providerOf([done, { ...done, usage: { ...usage, output: 8 } }]), request, { store, start }));
    expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
    expect(store.invocation(start.id)).toMatchObject({ ok: true, value: { usageState: 'conflict' } });
    expectOriginalBooking(store);
    store.close();
  });

  it('keeps complete counts without terminal evidence unresolved after EOF', async () => {
    const { store, start } = setup();
    await collected(invocationStream(providerOf([{ type: 'alive', usageObservation: { usage, completeness: 'complete' } }]), request, { store, start }));
    expect(store.invocation(start.id)).toMatchObject({ ok: true, value: { usageState: 'complete', terminal: false } });
    expectUnresolvedInvocation(store, {});
    store.close();
  });

  it('does not erase retry uncertainty with the final response usage', async () => {
    const { store, start } = setup();
    await collected(invocationStream(providerOf([retry(1), done]), request, { store, start }));
    expect(store.invocation(start.id)).toMatchObject({ ok: true, value: { usageState: 'incomplete', terminal: true, usage, issue: RETRY_UNCOUNTED } });
    store.close();
  });

  it.each([
    { said: 'each numbered once', events: [retry(1), retry(2), done], retries: 2 },
    { said: 'a number it never heard before it', events: [retry(3), done], retries: 3 },
    { said: 'a count begun again', events: [retry(1), retry(2), retry(1), done], retries: 3 },
    { said: 'its transport’s own count at its end', events: [{ ...done, usageObservation: { usage, completeness: 'complete', terminal: true, incompleteReason: SDK_UNCOVERED, retries: 2 } }], retries: 2 },
  ] satisfies readonly { readonly said: string; readonly events: readonly StreamEvent[]; readonly retries: number }[])('counts the tries a reserved call’s retries tell of, and lets admission pass it once ended: $said', async ({ events, retries }) => {
    const kept = await reservedCallHeard(events);
    expect(kept.store.reservedCalls(kept.start.parent)).toMatchObject({ ok: true, value: [{ reserved: RESERVED, retries, usage, usageState: 'incomplete' }] });
    expect(holdingAdmission(kept.store)).toEqual([]);
    kept.store.close();
  });

  it.each([
    { said: 'a retry with no number', events: [retry(null), done], issue: RETRY_UNCOUNTED },
    { said: 'a retry numbered nothing', events: [retry(0), done], issue: RETRY_UNCOUNTED },
    { said: 'a transport that was redirected, and counted nothing', events: [{ ...done, usageObservation: { usage, completeness: 'complete', terminal: true, incompleteReason: SDK_UNCOVERED } }], issue: SDK_UNCOVERED },
    { said: 'an uncounted retry after a counted one', events: [retry(1), retry(null), done], issue: RETRY_UNCOUNTED },
  ] satisfies readonly { readonly said: string; readonly events: readonly StreamEvent[]; readonly issue: string }[])('holds admission as before where its tries cannot be counted: $said', async ({ events, issue }) => {
    const kept = await reservedCallHeard(events);
    expect(holdingAdmission(kept.store)).toEqual([`${kept.start.id}: ${issue}`]);
    kept.store.close();
  });

  it('keeps room for the thought nobody counted in a call cut before its count, by how long it thought', async () => {
    vi.useFakeTimers();
    try {
      const kept: (number | undefined)[] = [];
      for (const [seconds, said] of [[0, 'cut'], [10, 'cut'], [10, 'silent'], [10, 'retried']] as const) {
        const stop = new AbortController();
        const { store, start } = setup(), end = vi.spyOn(store, 'endInvocation');
        const provider: Provider = { ...providerOf([]), async *stream() { if (seconds > 0 && said === 'cut') yield { type: 'thinking', tokens: 0, ended: false }; if (said === 'retried') yield retry(1); await vi.advanceTimersByTimeAsync(seconds * 1000); if (said === 'silent') stop.abort(); yield { type: 'error', message: 'cut' }; } };
        await collected(invocationStream(provider, { ...request, maxOutputTokens: 100_000 }, { store, start, signal: stop.signal }));
        kept.push(end.mock.calls[0]?.[1].most?.tokens);
        store.close();
      }
      // Refused before anything, its vendor's own retries among it: nothing. Ten seconds of thought, said or — a vendor that tells none — stopped by us in
      // silence: at least what a fast model writes in them.
      expect([kept[0], (kept[1] ?? 0) >= 4_000, (kept[2] ?? 0) >= 4_000, kept[3]]).toEqual([0, true, true, 0]);
    } finally { vi.useRealTimers(); }
  });

  it('keeps a call that reserved nothing of its own as it was: its retry is marked, never counted', async () => {
    const { store, start } = setup();
    const counted = vi.spyOn(store, 'invocationRetried');
    await collected(invocationStream(providerOf([retry(1), { ...done, usageObservation: { usage, completeness: 'complete', terminal: true, incompleteReason: SDK_UNCOVERED, retries: 1 } }]), request, { store, start }));
    expect([counted.mock.calls.length, holdingAdmission(store)]).toEqual([0, [`${start.id}: ${SDK_UNCOVERED}`]]);
    store.close();
  });

  it('keeps known usage when session close changes success into error', async () => {
    const { store, start } = setup(), provider = { ...providerOf([done]), close: () => Promise.reject(new Error('close failed')) };
    const metered = invocationProvider(provider, { ...start, store });
    expect((await spend(metered, request, new AbortController().signal)).ok).toBe(false);
    expectOriginalBooking(store);
    store.close();
  });

  it('keeps early-return finalization failure unresolved and rejects iterator return', async () => {
    const { store, start } = setup(), failed = { ...store, endInvocation: () => err(new Error('end write failed')) };
    const iterator = invocationStream(providerOf([done]), request, { store: failed, start });
    expect((await iterator.next()).value).toMatchObject({ type: 'done' });
    await expect(iterator.return(undefined)).rejects.toThrow('end write failed');
    expectUnresolvedInvocation(store, { since: Number.MAX_SAFE_INTEGER });
    store.close();
  });

  it('assigns separate invocation ids to rounds while preserving one parent', async () => {
    const { store, start } = setup(), began = vi.spyOn(store, 'beginInvocation');
    const metered = invocationProvider(providerOf([done]), { ...start, store });
    await collected(metered.stream(request)); await collected(metered.stream(request));
    expect(new Set(began.mock.calls.map(([call]) => call.id)).size).toBe(2);
    expect(began.mock.calls.map(([call]) => call.parent)).toEqual([start.parent, start.parent]);
    expect(store.usage({})).toMatchObject({ ok: true, value: [expect.objectContaining(usage), expect.objectContaining(usage)] });
    store.close();
  });
});
