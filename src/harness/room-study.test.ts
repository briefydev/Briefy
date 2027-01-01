import type { Store } from '../memory/store.js';
// Earned autonomy, measured (rooms P2, task row 6): a room's minutes are counted once each, a streak of clean rounds
// earns one card, a yes is a grant that lets a small clean change be taken by itself, and `/study` says what it cost.
import { describe, expect, it } from 'vitest';
import { ROOM_AUTONOMY } from '../core/budgets.js';
import { CUT_OFF } from '../core/cut-off.js';
import { stampedSchema, type EventBus, type Stamped } from '../core/events.js';
import { bootHarness } from './fixture.js';
import { createRoomMarks, grantTake, roundClosed, streakOf, studyText, takesItself, type Earned } from './room-study.js';
import { UP } from './up-marks.js';
import { placesIn } from './delivery.js';

const MINUTE = ROOM_AUTONOMY.minuteMs;
const YES = 'yes, small clean ones';

/** A store, a bus that writes into it, and a card answered with `answer`. */
const world = (answer: string): Earned & { readonly store: Earned['store'] & Pick<Store, 'tasks' | 'goals' | 'appendEvent'>; readonly cards: string[] } => {
  const { store } = bootHarness();
  let seq = 0;
  const cards: string[] = [];
  const bus = { emit: (e: Parameters<EventBus['emit']>[0]): Stamped => { seq += 1; const s = stampedSchema.parse({ ...e, seq, at: 0, repo: '' }); store.appendEvent(s); return s; } };
  return { store, bus, repo: '', cards, asker: { ask: (text: string) => { cards.push(text); return Promise.resolve(answer); } } };
};

const cleanRounds = async (w: Earned, n: number): Promise<void> => {
  for (let i = 0; i < n; i += 1) {
    const taskId = `t${String(i)}`;
    await roundClosed(w, { taskId, clean: true, lines: 10, auto: false });
    w.bus.emit({ type: 'task.merged', taskId, branch: `b${String(i)}`, files: [], auto: false });
  }
};

describe('a room’s own record', () => {
  it('takes no change by itself for a phone cut off since it asked', () => {
    const w = world('no');
    grantTake(w, 'test');
    expect([takesItself(w, 0, 10), takesItself({ ...w, off: () => CUT_OFF }, 0, 10)]).toEqual([true, false]);
  });

  it('counts a minute you typed once, and a reading only when it changes', () => {
    const w = world('no');
    let now = 0;
    const marks = createRoomMarks(w.bus, () => now);
    marks.typed('7');
    marks.typed('7');
    now = MINUTE;
    marks.typed('7');
    marks.state('7', 'working');
    marks.state('7', 'working');
    marks.state('7', 'idle');
    const rows = w.store.recent(['room.input', 'room.state'], 10, '');
    expect(rows.ok ? rows.value.map((e) => e.type) : []).toEqual(['room.input', 'room.input', 'room.state', 'room.state']);
  });
});

describe('earned autonomy', () => {
  it('offers auto-take once a streak of clean rounds is reached, and not before', async () => {
    const w = world(YES);
    await cleanRounds(w, ROOM_AUTONOMY.streak - 1);
    expect(w.cards).toEqual([]);
    expect(takesItself(w, 0, 10)).toBe(false);
    await cleanRounds(w, 1);
    expect(w.cards).toHaveLength(1);
    expect(takesItself(w, 0, 10)).toBe(true);
  });

  it('never takes a change that blocks or is large, earned or not', async () => {
    const w = world(YES);
    await cleanRounds(w, ROOM_AUTONOMY.streak);
    expect(takesItself(w, 1, 10)).toBe(false);
    expect(takesItself(w, 0, ROOM_AUTONOMY.smallLines + 1)).toBe(false);
  });

  it('starts the streak again after a round that was not clean', async () => {
    const w = world('not now');
    await cleanRounds(w, 3);
    await roundClosed(w, { taskId: 'x', clean: false, lines: 10, auto: false });
    await cleanRounds(w, 1);
    expect(streakOf(w.store, '')).toBe(1);
  });

  it('asks again only after another full streak, when you said not now', async () => {
    const w = world('not now');
    await cleanRounds(w, ROOM_AUTONOMY.streak + 1);
    expect(w.cards).toHaveLength(1);
    expect(takesItself(w, 0, 10)).toBe(false);
  });
});

describe('/study', () => {
  it('says your active minutes per merged change', async () => {
    const w = world('not now');
    let now = 0;
    const marks = createRoomMarks(w.bus, () => now);
    for (let m = 0; m < 4; m += 1) {
      now = m * MINUTE;
      marks.typed('t0');
    }
    await cleanRounds(w, 2);
    // One slot of two taken, nothing waiting, written before the week and holding through it (`slot-idle.ts`), and the
    // daemon up only for its last two hours: one life beating every ten minutes until now (`up-marks.ts`). Up: 2 h of
    // 2 slots, 4 slot-hours, half free; the other 166 h of the week the daemon was not known up. The review places the
    // same record carries are counted apart: none of 2 taken, all 4 place-hours free.
    w.bus.emit({ type: 'wip.changed', taken: 1, waiting: 0, limit: 2, reviews: { taken: 0, waiting: 0, limit: 2 } });
    const since = Date.now() - 2 * 60 * MINUTE;
    for (let beat = 0; beat <= 12; beat += 1) w.store.appendEvent(stampedSchema.parse({ type: 'daemon.up', since, at: since + beat * UP.beatMs, seq: 1000 + beat, repo: '' }));
    const text = studyText({ ...w, places: placesIn(w.store) });
    expect(text).toContain('slot time, last 7 days: 50% free of 4.0 slot-hours — 0% while work waited, 50% with nothing waiting · 166.0 h the daemon was down or not known up, unavailable');
    expect(text).toContain('review place time, last 7 days: 100% free of 4.0 slot-hours — 0% while work waited, 100% with nothing waiting · 166.0 h');
    expect(text).toContain('agents: 2 merged — 2 by your card, 0 taken by themselves');
    expect(text).toContain('your active minutes per merged change: 2 (by hand 2');
    expect(text).toContain('clean rounds in a row: 2');
  });

  it('says how to start when nothing merged yet', () => {
    const w = world('no');
    expect(studyText({ ...w, places: placesIn(w.store) })).toContain('no agent’s work merged yet');
  });
});
