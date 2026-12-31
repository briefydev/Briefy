import { describe, expect, it } from 'vitest';
import { createBus, type Event, type Stamped } from '../core/events.js';
import { ok, valuesOf } from '../core/result.js';
import { freshStore } from '../harness/fixture.js';
import { lastSaved, turnsKept } from '../providers/thread-carry.js';
import { CHAT_MARKS, chatsOf, recentIn, windowsOf } from './chats.js';
import type { EventWindow } from './store-events.js';

const cleared = (seq: number): Stamped => ({ type: 'chat.cleared', seq, at: seq });
const restored = (seq: number, from: number, apart?: true): Stamped => ({ type: 'chat.restored', from, ...(apart === undefined ? {} : { apart }), seq, at: seq });

describe('the stretches of a folder’s log that make up each chat', () => {
  /** Where every Briefy before this one read the conversation from: the newest mark's start, and on to now. */
  const startBefore = (marks: readonly Stamped[]): number => {
    const last = marks.at(-1);
    if (last?.type === 'chat.cleared') return last.seq;
    return last?.type === 'chat.restored' ? last.from : 0;
  };

  it.each([
    ['no mark', []],
    ['a clear', [cleared(10)]],
    ['a clear, then the folder left', [cleared(10), cleared(20)]],
    ['^Z after leaving', [cleared(10), cleared(20), restored(30, 10)]],
    ['^Z back to the first line', [cleared(10), restored(20, 0)]],
    ['^Z twice, a clear between', [cleared(10), restored(20, 0), cleared(30), restored(40, 0)]],
  ] satisfies readonly (readonly [string, readonly Stamped[]])[])('reads rows as Briefy 0.8.0 wrote them as it always did, after %s', (_after, marks) => {
    const start = startBefore(marks);
    expect(chatsOf(marks).open).toEqual({ id: start, spans: [{ seq: start }] });
    // The one window a read took before: from the start on, none before the folder's birth.
    expect(windowsOf(chatsOf(marks).open, 7)).toEqual([{ seq: start, at: 7 }]);
  });

  it('goes on with an older chat apart from the chats that came after it, each of which stays one of its own', () => {
    const back = [cleared(10), cleared(20), restored(30, 10, true)];
    expect(chatsOf(back)).toEqual({ open: { id: 10, spans: [{ seq: 10, before: 20 }, { seq: 30 }] }, closed: [{ id: 0, spans: [{ seq: 0, before: 10 }] }, { id: 20, spans: [{ seq: 20, before: 30 }] }] });
    expect(chatsOf([...back, cleared(40), restored(50, 10, true)]).open).toEqual({ id: 10, spans: [{ seq: 10, before: 20 }, { seq: 30, before: 40 }, { seq: 50 }] });
    // …and back again to the chat it left.
    const again = chatsOf([...back, restored(40, 20, true)]);
    expect([again.open, again.closed.find((c) => c.id === 10)]).toEqual([{ id: 20, spans: [{ seq: 20, before: 30 }, { seq: 40 }] }, { id: 10, spans: [{ seq: 10, before: 20 }, { seq: 30, before: 40 }] }]);
  });

  it('keeps what an earlier ^Z read on through inside a chat gone back to later', () => {
    expect(chatsOf([cleared(10), cleared(20), restored(30, 10), cleared(40), restored(50, 10, true)]).open).toEqual({ id: 10, spans: [{ seq: 10, before: 40 }, { seq: 50 }] });
  });
});

describe('a chat read across its stretches', () => {
  const row = (seq: number): Stamped => cleared(seq);
  /** A log of rows 10 to 12 and 30 to 31, each read keeping the newest `limit` of its window; each read's start and limit. */
  const logged = () => {
    const asked: (readonly [number | undefined, number])[] = [], rows = [10, 11, 12, 30, 31].map(row);
    const recent = (_types: readonly string[], limit: number, _repo?: string, from: EventWindow = {}) => {
      asked.push([from.seq, limit]);
      return ok(rows.filter((r) => r.seq >= (from.seq ?? 0) && r.seq < (from.before ?? Infinity)).slice(-limit));
    };
    return { asked, store: { recent } };
  };
  const WINDOWS: readonly EventWindow[] = [{ seq: 10, before: 20 }, { seq: 30 }];

  it('takes the newest rows first, and an older stretch only for what is left of the limit', () => {
    const four = logged();
    expect(valuesOf(recentIn(four.store, { types: ['x'], limit: 4 }, WINDOWS)).map((r) => r.seq)).toEqual([11, 12, 30, 31]);
    expect(four.asked).toEqual([[30, 4], [10, 2]]);
    const two = logged();
    expect(valuesOf(recentIn(two.store, { types: ['x'], limit: 2 }, WINDOWS)).map((r) => r.seq)).toEqual([30, 31]);
    expect(two.asked).toHaveLength(1);
  });

  /** A store with rows said in order, and the open chat's windows as the marks now say them. */
  const said = (events: readonly Event[]): { readonly store: ReturnType<typeof freshStore>; readonly open: () => readonly EventWindow[] } => {
    const store = freshStore(), bus = createBus((event) => store.nextSeq(event));
    for (const e of events) bus.emit(e);
    return { store, open: () => windowsOf(chatsOf(valuesOf(store.recent(CHAT_MARKS, Number.MAX_SAFE_INTEGER))).open, 0) };
  };
  const totals = (input: number): Record<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number }> => ({ m: { inputTokens: input, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } });
  const turn = (id: string, input: string): readonly Event[] => [
    { type: 'turn.started', turnId: id, kind: 'chat', input },
    { type: 'turn.delta', turnId: id, text: `on ${input}` },
    { type: 'turn.done', turnId: id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 1 },
  ];

  it('opens on the session the chat gone back to saved, with its totals, never on the later chat’s saved after it', () => {
    const { store, open } = said([
      { type: 'front.saved', by: 'cli', id: 'first', totals: totals(100) },
      { type: 'chat.cleared' },
      { type: 'front.saved', by: 'cli', id: 'later', totals: totals(900) },
    ]);
    expect(lastSaved(store, 'cli', { start: open() })).toMatchObject({ id: 'later', totals: totals(900) });
    createBus((event) => store.nextSeq(event)).emit({ type: 'chat.restored', from: 0, apart: true });
    expect(lastSaved(store, 'cli', { start: open() })).toMatchObject({ id: 'first', totals: totals(100) });
    store.close();
  });

  it('recaps the turns of the chat gone back to and what came after the switch, and none of the chat between', () => {
    const { store, open } = said([...turn('a', 'first'), { type: 'chat.cleared' }, ...turn('b', 'between'), { type: 'chat.restored', from: 0, apart: true }, ...turn('c', 'after')]);
    expect(turnsKept(store, open(), { id: 'fake:a' }).map((t) => [t.asked, t.said])).toEqual([['first', 'on first'], ['after', 'on after']]);
    store.close();
  });
});
