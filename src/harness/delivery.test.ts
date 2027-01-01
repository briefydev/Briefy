// Front-door E6: what Briefy's own work took to deliver, off the store. The scenario is written out by hand, so every
// number below is the scenario's, not the code's.
import { describe, expect, it } from 'vitest';
import { deliveryLines, deliveryOf, deliveryText, placesIn, studyGet, unitsOf, type Metrics } from './delivery.js';
import { freshStore } from './fixture.js';
import { stampedSchema, type Stamped } from '../core/events.js';
import { forRepo } from '../memory/store-repo.js';
import { idleLine } from './slot-idle.js';
import { UP } from './up-marks.js';

const HOUR = 3_600_000;
const isMetrics = (v: unknown): v is Metrics => typeof v === 'object' && v !== null && 'slots' in v && 'reviews' in v;
const row = (id: string, at: number, o: { readonly mode?: string; readonly reviewOf?: string; readonly goalId?: string } = {}): Parameters<typeof unitsOf>[0][number] => ({ id, at, mode: o.mode ?? 'implement', reviewOf: o.reviewOf ?? null, state: 'done', goalId: o.goalId ?? null });
const base = { repo: '' } as const;
const merged = (taskId: string, at: number, seq: number): Stamped => ({ type: 'task.merged', taskId, branch: 'b', files: [], auto: false, at, seq, ...base });
const typed = (input: string, at: number, seq: number, kind: 'command' | 'event' = 'command'): Stamped => ({ type: 'turn.started', turnId: `t${String(seq)}`, kind, input, at, seq, ...base });

describe('what Briefy\'s own work took to deliver', () => {
  it('keeps paused and failed planned work in the open cohort', () => {
    for (const state of ['awaiting', 'failed'] as const) {
      const interruption: Stamped = { type: 'goal.dropped', goalId: 'g1', state, reason: 'can resume', at: HOUR, seq: 1, ...base };
      const goals = [{ id: 'g1', at: 0 }];
      expect(deliveryOf(unitsOf([], [interruption], 0, goals))).toMatchObject({ filed: 1, open: 1, dropped: 0 });
      expect(deliveryOf(unitsOf([], [{ ...interruption, state: 'dropped' }], 0, goals))).toMatchObject({ filed: 1, open: 0, dropped: 1 });
    }
  });
  // Task 1 is filed at 0; its review #2 asks a fix, #3, which lands at 5 h after one /merge and one card you answered.
  // Task 4, filed at 1 h, is resumed once and still open; task 5 is dropped; task 6 was filed before the week.
  const rows = [row('1', 0), row('2', HOUR, { mode: 'review', reviewOf: '1' }), row('3', 2 * HOUR, { reviewOf: '2' }), row('4', HOUR), row('5', 2 * HOUR), row('6', -10 * HOUR)];
  const events: readonly Stamped[] = [
    typed('/resume #4 with the red lines', 2 * HOUR, 1),
    { type: 'question.asked', questionId: 'q1', text: 'merge #3?', options: ['yes', 'no'], taskId: '3', at: 3 * HOUR, seq: 2, ...base },
    { type: 'question.answered', questionId: 'q1', answer: 'yes', by: 'owner', at: 3 * HOUR, seq: 3, ...base },
    { type: 'question.answered', questionId: 'q1', answer: 'yes', at: 3 * HOUR, seq: 4, ...base },
    typed('/merge 3', 4 * HOUR, 5),
    typed('event: task #1 done — /merge 1 lands it', 4 * HOUR, 6, 'event'),
    merged('3', 5 * HOUR, 7),
    merged('1', 6 * HOUR, 8),
    { type: 'task.dismissed', taskId: '5', at: 6 * HOUR, seq: 9, ...base },
  ];

  it('counts each piece from its brief to its first landing, and the touches it took after filing', () => {
    const units = unitsOf(rows, events, -HOUR);
    expect(units).toEqual([
      { id: '1', filedAt: 0, mergedAt: 5 * HOUR, dropped: false, touches: 2, machine: 0 },
      { id: '4', filedAt: HOUR, mergedAt: null, dropped: false, touches: 1, machine: 0 },
      { id: '5', filedAt: 2 * HOUR, mergedAt: null, dropped: true, touches: 0, machine: 0 },
    ]);
  });

  it('says the numbers with what they were counted over, and the one it cannot count yet', () => {
    expect(deliveryLines(deliveryOf(unitsOf(rows, events, -HOUR)), 7)).toEqual([
      'Briefy\'s own work, last 7 days: 3 filed — 1 landed, 1 still open, 1 dropped',
      'brief to landed: median 5.0 h, p90 5.0 h (over 1 landed)',
      'touches after filing, per landed piece: median 2, p90 2 · 0 of 1 landed with none · 0 of 2 by a script or an agent (senders kept from 2026-10-27; before, every line reads as yours)',
    ]);
    expect(deliveryLines(deliveryOf([]), 7)).toEqual(['Briefy\'s own work, last 7 days: nothing filed']);
  });

  // Front-door E6 (C6 "a versioned metric query"): `/study` was words alone, so a script had to read numbers out of prose.
  // `study.get` answers the same numbers whole, versioned, each with what it was counted over or why it cannot be.
  it('hands a script the numbers /study says, whole and versioned, and says why where one cannot be counted', async () => {
    const counted = deliveryOf(unitsOf(rows, events, -HOUR));
    expect(counted).toMatchObject({ filed: 3, landed: 1, open: 1, dropped: 1, lead: { medianMs: 5 * HOUR, p90Ms: 5 * HOUR, over: 1 }, touches: { median: 2, p90: 2, untouched: 0, total: 2, byMachine: 0, over: 1 } });
    expect('senders' in counted.touches ? counted.touches.senders : '').toContain('2026-10-27');
    expect(deliveryOf([{ id: '4', filedAt: HOUR, mergedAt: null, dropped: false, touches: 1, machine: 0 }])).toMatchObject({ filed: 1, open: 1, lead: { unavailable: 'nothing landed yet' }, touches: { unavailable: 'nothing landed yet' } });
    const store = freshStore();
    const get = studyGet({ store, repo: '/repo', places: placesIn(store) });
    const week = await get({ days: 3 }, undefined);
    expect(week.ok ? week.value : week).toMatchObject({ version: 1, repo: '/repo', window: { days: 3 }, delivery: { filed: 0 }, slots: { slotMs: 0 } });
    expect((await get({ days: 0 }, undefined)).ok).toBe(false);
    store.close();
  });

  // An attached repo's store reads its own repo's events alone, and the daemon's up marks carry none. The daemon was up
  // for the last 2 h, beating every 10 minutes, with one of its 2 slots taken by repo /b's work the whole time, and no
  // review place taken of 2: 4 slot-hours up, half free; the other 166 h of the week it was not known up. Read through
  // /a's view, /study would find the daemon never up and every slot record another repo's.
  it('counts the daemon’s places in an attached repo off the whole log, in /study and study.get alike', async () => {
    const shared = freshStore();
    const since = Date.now() - 2 * HOUR;
    shared.appendEvent(stampedSchema.parse({ type: 'wip.changed', taken: 1, waiting: 0, limit: 2, reviews: { taken: 0, waiting: 0, limit: 2 }, at: since, seq: 1, repo: '/b' }));
    for (let beat = 0; beat <= 12; beat += 1) shared.appendEvent(stampedSchema.parse({ type: 'daemon.up', since, at: since + beat * UP.beatMs, seq: 10 + beat, repo: '' }));
    const view = forRepo(shared, '/a');
    const d = { store: view, repo: '/a', places: placesIn(shared) };
    const text = deliveryText(d);
    expect(text).toContain('slot time, last 7 days: 50% free of 4.0 slot-hours — 0% while work waited, 50% with nothing waiting · 166.0 h the daemon was down or not known up, unavailable');
    expect(text).toContain('review place time, last 7 days: 100% free of 4.0 slot-hours');
    expect(deliveryText({ ...d, places: placesIn(view) })).toContain('slot time, last 7 days: unavailable — no time up with a slot record and a cap above 0 · 168.0 h the daemon was down or not known up');
    const got = await studyGet(d)(undefined, undefined);
    if (!got.ok || !isMetrics(got.value)) throw new Error('study.get answered no numbers');
    const { slots, reviews } = got.value;
    if ('unavailable' in slots || 'unavailable' in reviews) throw new Error('places unavailable');
    expect(text.split('\n').slice(-2)).toEqual([idleLine(slots, 7, 'slot time'), idleLine(reviews, 7, 'review place time')]);
    // Only numbers come out of the daemon's door, split by what held the work: no task, repo or name of another.
    expect(Object.keys(slots).sort()).toEqual(['downMs', 'freeMs', 'noCapMs', 'overMs', 'slotMs', 'unknownMs', 'waitedMs', 'why']);
    expect(JSON.stringify(got.value)).not.toContain('/b');
    shared.close();
  });

  // A goal is one piece: g1, filed at 1 h, plans tasks 7 and 8 (and a review of 8, #9) and lands by `goal.merged` at
  // 9 h — its tasks never get a `task.merged` (in a real store: 316 merged goal tasks, none). One `/resume 7`
  // and one `/merge g1` are its two touches; g2 is dropped whole. Read by their tasks alone, 7, 8 and 9's root would be
  // two open pieces.
  it('counts a goal as one piece, landed when it merges', () => {
    const goalRows = [row('7', 2 * HOUR, { goalId: 'g1' }), row('8', 2 * HOUR, { goalId: 'g1' }), row('9', 3 * HOUR, { mode: 'review', reviewOf: '8' }), row('12', 2 * HOUR, { goalId: 'g2' })];
    const goalEvents: readonly Stamped[] = [
      typed('/resume 7 the checks went red', 4 * HOUR, 1),
      typed('/merge g1', 8 * HOUR, 2),
      { type: 'goal.merged', goalId: 'g1', branch: 'goal/g1', at: 9 * HOUR, seq: 3, ...base },
      { type: 'goal.dropped', goalId: 'g2', reason: 'by you', at: 9 * HOUR, seq: 4, ...base },
    ];
    expect(unitsOf(goalRows, goalEvents, 0, [{ id: 'g1', at: HOUR }, { id: 'g2', at: HOUR }])).toEqual([
      { id: 'g1', filedAt: HOUR, mergedAt: 9 * HOUR, dropped: false, touches: 2, machine: 0 },
      { id: 'g2', filedAt: HOUR, mergedAt: null, dropped: true, touches: 0, machine: 0 },
    ]);
  });

  // A touch says who made it — `briefy say` and an agent's lines carry `from`; the user's composer and phone are the
  // person. Task 30's `/resume 30` came from a script, its `/merge 30` from the composer.
  it('says how many touches a script or an agent made', () => {
    const fromSay: Stamped = { type: 'turn.started', turnId: 't1', kind: 'command', input: '/resume 30', from: 'briefy say', at: HOUR, seq: 1, ...base };
    const fromPhone: Stamped = { type: 'turn.started', turnId: 't2', kind: 'command', input: '/tell 30 keep going', from: 'your phone', at: HOUR, seq: 2, ...base };
    const units = unitsOf([row('30', 0)], [fromSay, fromPhone, typed('/merge 30', 2 * HOUR, 3), merged('30', 3 * HOUR, 4)], 0);
    expect(units).toEqual([{ id: '30', filedAt: 0, mergedAt: 3 * HOUR, dropped: false, touches: 3, machine: 1 }]);
    expect(deliveryLines(deliveryOf(units), 7)[2]).toContain('· 1 of 3 by a script or an agent');
  });

  // Task 20 is filed at 0, its review #21 is taken off the board at 1 h, it is resumed at 3 h and lands at 8 h: 8 h from
  // its brief, not from the resume, and never dropped. Its card q9 is answered by you, the answer arrives twice, the card
  // is asked again and answered once more: two touches. Before, the review's dismissal dropped the piece and the
  // redelivered answer was a third touch.
  it('keeps the clock and the piece through a resume and a dropped review, and counts a redelivered answer once', () => {
    const asked = (seq: number): Stamped => ({ type: 'question.asked', questionId: 'q9', text: 'go on?', options: ['yes', 'no'], taskId: '20', at: 2 * HOUR, seq, ...base });
    const answered = (seq: number): Stamped => ({ type: 'question.answered', questionId: 'q9', answer: 'yes', by: 'owner', at: 2 * HOUR, seq, ...base });
    const cohort: readonly Stamped[] = [
      { type: 'task.dismissed', taskId: '21', at: HOUR, seq: 1, ...base },
      asked(2), answered(3), answered(4), asked(5), answered(6),
      { type: 'task.resumed', taskId: '20', at: 3 * HOUR, seq: 7, ...base },
      merged('20', 8 * HOUR, 8),
    ];
    expect(unitsOf([row('20', 0), row('21', HOUR, { mode: 'review', reviewOf: '20' })], cohort, 0)).toEqual([{ id: '20', filedAt: 0, mergedAt: 8 * HOUR, dropped: false, touches: 2, machine: 0 }]);
  });
});
