// A card whose answer is for the next call that is the same, once the hook that asked has ended.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PermissionRequest, RoomPermit } from '../workers/adapter.js';
import { describePermission } from '../workers/describe.js';
import { lastingCards } from './lasting-card.js';

type Said = Awaited<ReturnType<RoomPermit>>;
const REQ: PermissionRequest = describePermission('Bash', { command: 'git push' }, '/w');
/** How long a call waits for its card here. */
const SHORT_MS = 20, LONG_MS = 60_000;
const cards = (waitedMs = SHORT_MS) => {
  vi.useFakeTimers();
  const put: { readonly answer: (said: Said) => void; readonly signal: AbortSignal; readonly here: boolean }[] = [];
  const permit: RoomPermit = (_req, signal, how) => { const said = Promise.withResolvers<Said>(); put.push({ answer: said.resolve, signal, here: how?.here === true }); return said.promise; };
  const { ask, close, turnEnded } = lastingCards(permit, waitedMs);
  return { put, close, turnEnded, /** One that waits a short time is asked, and that time is over. */
    ask: async (key = 'push', signal?: AbortSignal, how?: Parameters<typeof ask>[3]) => { const said = ask(key, REQ, signal, how); if (waitedMs === SHORT_MS) await vi.advanceTimersByTimeAsync(SHORT_MS); return said; } };
};

afterEach(() => vi.useRealTimers());

describe('a card that outlasts its hook', () => {
  it('stays open for the calls that are the same, and its yes is for one of them', async () => {
    const { put, ask } = cards();
    expect([await ask(), await ask(), put.length, put[0]?.here, put[0]?.signal.aborted]).toEqual(['open', 'open', 1, true, false]);
    put[0]?.answer('allow');
    expect([await ask(), await ask(), put.length]).toEqual(['allow', 'open', 2]);
  });

  it('gives its yes to no other call', async () => {
    const { put, ask } = cards();
    await ask();
    put[0]?.answer('allow');
    expect([await ask('another'), put.length, await ask()]).toEqual(['open', 2, 'allow']);
  });

  it.each(['allow', 'deny'] as const)('gives one answer (%s) to one of two calls that wait for it together, and tells the other so', async (said) => {
    const { put, ask } = cards(LONG_MS), both = Promise.all([ask(), ask()]);
    put[0]?.answer(said);
    expect([await both, put.length]).toEqual([[said, 'another'], 1]);
  });

  it('keeps a yes for every later call of its key where it is asked for so, given while one waits or not, until it is closed', async () => {
    const { put, ask, turnEnded, close } = cards(), kept = (key: string): ReturnType<typeof ask> => ask(key, undefined, { keepsYes: true });
    await kept('one');
    put[0]?.answer('allow');
    expect(await kept('one')).toBe('allow');
    for (let turn = 0; turn < 3; turn += 1) turnEnded();
    expect([await kept('one'), await kept('two'), put.length]).toEqual(['allow', 'open', 2]);
    close();
    expect([await kept('one'), put.length]).toEqual(['open', 3]);
    const long = cards(LONG_MS), both = Promise.all([long.ask('one', undefined, { keepsYes: true }), long.ask('one', undefined, { keepsYes: true })]);
    long.put[0]?.answer('allow');
    expect(await both).toEqual(['allow', 'allow']);
  });

  it('closes on a no, which the next call hears once, and is put again where nobody answered', async () => {
    const { put, ask } = cards();
    await ask();
    put[0]?.answer('deny');
    expect([await ask(), await ask(), put.length]).toEqual(['deny', 'open', 2]);
    put[1]?.answer(null);
    // The card is down once its answer was heard.
    await vi.advanceTimersByTimeAsync(0);
    expect([await ask(), put.length]).toEqual(['open', 3]);
  });

  it('ends with the turn after the one it was asked in, answered or not, and is not used after that', async () => {
    for (const yes of [true, false]) {
      const { put, ask, turnEnded } = cards();
      await ask();
      turnEnded();
      if (yes) put[0]?.answer('allow');
      expect(put[0]?.signal.aborted).toBe(false);
      turnEnded();
      expect([put[0]?.signal.aborted, await ask(), put.length]).toEqual([true, 'open', 2]);
    }
  });

  it('gives its yes in the turn after the one it was asked in', async () => {
    const { put, ask, turnEnded } = cards();
    await ask();
    turnEnded();
    put[0]?.answer('allow');
    expect([await ask(), put.length]).toEqual(['allow', 1]);
  });

  it('is not put up for a call that was stopped before', async () => {
    const { put, ask } = cards();
    expect([await ask('push', AbortSignal.abort()), put.length]).toEqual([null, 0]);
  });

  it('comes down where its call is stopped while it waits, or its session ends, and not where its hook has ended', async () => {
    const { put, ask, close } = cards(LONG_MS), stop = new AbortController(), waiting = ask('push', stop.signal);
    stop.abort();
    expect(put[0]?.signal.aborted).toBe(true);
    put[0]?.answer(null);
    expect(await waiting).toBeNull();
    const short = cards(), over = new AbortController();
    await short.ask('push', over.signal);
    over.abort();
    expect(short.put[0]?.signal.aborted).toBe(false);
    short.close();
    close();
    expect(short.put[0]?.signal.aborted).toBe(true);
    short.put[0]?.answer('allow');
    expect([await short.ask(), short.put.length]).toEqual(['open', 2]);
  });
});
