import { describe, expect, it } from 'vitest';
import { bootHarness } from './fixture.js';
import { taskIn } from '../memory/store.js';
import { emptyReport } from '../workers/report.js';
import { NOTHING_TO_READ } from '../core/words.js';
import { roomVerdicts, type Verdict } from './room-verdict.js';
import { knownBlocking } from './room-done.js';
import type { Event } from '../core/events.js';

/** A room whose `/done` passed its checks and waits on the review: the reads its card is raised with, in order. */
const waitingRoom = (endings: (room: string, review: string) => readonly Event[]): readonly unknown[] => {
  const h = bootHarness();
  try {
    const room = h.store.addTask('build the reports page', 'implement'), review = h.store.addTask('Review the reports page', 'review');
    if (!room.ok || !review.ok) throw new Error('no rows');
    expect(h.store.updateTask(review.value, { reviewOf: room.value }).ok).toBe(true);
    const checked = { passed: true, checks: [], report: emptyReport({ summary: 'the reports page', confidence: 1 }), changed: [] };
    const rooms = new Map([[room.value, { lease: null, phase: '', state: 'idle' as const, claimed: '', checked }]]);
    const reads: unknown[] = [];
    const raced = (_id: string, v: Verdict): boolean => { reads.push('read' in v ? v.read : v); return true; };
    const verdicts = roomVerdicts({ d: { ...h, repo: '', say: () => undefined }, bus: h.bus, rooms, rowOf: (id) => taskIn(h.store, id), letGo: () => Promise.resolve(), raced });
    for (const e of endings(room.value, review.value)) h.bus.emit(e);
    verdicts.close();
    return reads;
  } finally { h.store.close(); }
};

describe('a room waiting on its review', () => {
  it('gets one card, the unread one, where its work got a word before the review row ended with no change', () => {
    expect(waitingRoom((room, review) => [
      { type: 'task.unreviewed', taskId: room, why: 'unchanged' },
      { type: 'task.failed', taskId: review, message: 'review: none · no changes to review', noChanges: true },
    ])).toEqual([{ none: NOTHING_TO_READ.unchanged, wanted: false }]);
  });

  it('gets one card that asks where its work got no word, saying git could not say what it holds, never that the review did not finish', () => {
    const reads = waitingRoom((_room, review) => [{ type: 'task.failed', taskId: review, message: 'review: none · no changes to review', noChanges: true }]);
    const read = { none: 'nothing read this: its review found no change, and git could not say what its branch holds', wanted: true };
    expect(reads).toEqual([read]);
    // Not known clean, so a room that earned taking its work by itself still asks.
    expect(knownBlocking(read)).toEqual({ unknown: read.none });
  });

  it('is told a review that failed did not finish', () => {
    expect(waitingRoom((_room, review) => [{ type: 'task.failed', taskId: review, message: 'the reviewer stopped' }]))
      .toEqual([{ none: 'the review did not finish: the reviewer stopped', wanted: true }]);
  });
});
