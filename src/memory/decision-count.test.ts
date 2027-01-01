import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { seedStore } from './fixture.js';

/** A decision the supervisor wrote in `repo`, parked where it has a lift, waiting until `until`. */
const decided = (seq: number, repo: string, o: { readonly lift?: string; readonly until?: number } = {}): Stamped =>
  ({ type: 'supervisor.decided', taskId: String(seq), what: `act ${String(seq)}`, outcome: o.lift === undefined ? 'allowed' : 'parked', lift: o.lift ?? '', until: o.until ?? 0, seq, at: seq, repo });

describe('the supervisor’s decisions, counted', () => {
  it('counts each reading of the repo as `recent` reads it, parked apart from the rest', () => {
    const store = seedStore([]);
    const events = [decided(1, '/r'), decided(2, '/r'), decided(3, '/r'), decided(4, '/r', { lift: 'a' }), decided(5, '/r', { lift: 'b' }), decided(6, '/o'), decided(7, '/o'), decided(8, '/o'), decided(9, '/o'), decided(10, '')];
    for (const e of events) store.appendEvent(e);
    // Other kinds of event are never counted.
    store.appendEvent({ type: 'decision.made', taskId: '1', question: 'q', answer: 'a', until: 0, reason: 'r', seq: 11, at: 11, repo: '/r' });
    expect(['/r', '/o', '', undefined].map((repo) => store.decidedCount(repo))).toEqual([
      { ok: true, value: { parked: 2, other: 3 } },
      { ok: true, value: { parked: 0, other: 4 } },
      { ok: true, value: { parked: 0, other: 1 } },
      { ok: true, value: { parked: 2, other: 8 } },
    ]);
    store.close();
    expect(store.decidedCount('/r').ok).toBe(false);
  });

  it('reads the parks still waiting by their own deadline: not one whose wait is over, not a decision, not another repo’s', () => {
    const store = seedStore([]), now = 100;
    const events = [decided(1, '/r', { lift: 'a', until: 150 }), decided(2, '/r', { lift: 'b', until: 50 }), decided(3, '/r', { lift: 'c' }), decided(4, '/r', { until: 200 }), decided(5, '/o', { lift: 'd', until: 500 }), decided(6, '/r', { lift: 'e', until: 101 })];
    for (const e of events) store.appendEvent(e);
    const waiting = store.parksWaiting('/r', now);
    expect(waiting.ok ? waiting.value.map((e) => e.seq) : waiting.error.message).toEqual([1, 6]);
    store.close();
  });
});
