import { describe, expect, it } from 'vitest';
import { createWatch, type Spent } from './watch.js';

/** A leg that spent `n` tokens, none of them from a cache: the two readings agree and the weight is moot. */
const spent = (n: number): Spent => ({ weighted: n, raw: n, cacheRatio: 1 });

describe('task watch', () => {
  it('alerts when the served model changes under a task', () => {
    const w = createWatch();
    expect(w.model(null)).toBeNull();
    expect(w.model('m-1')).toBeNull();
    expect(w.model('m-1')).toBeNull();
    expect(w.model('m-2')?.kind).toBe('model-mismatch');
    w.retarget('m-2');
    expect(w.model('m-2')).toBeNull();
    expect(w.model('m-1')?.kind).toBe('model-mismatch');
  });
  // 27.1 row 1.29: a fresh `createWatch()` on every rotation made the task's bound a per-session one, and now that the
  // daemon asks for the rotations itself, that loop has a motor. What is the *session's* starts again, so the rotation
  // cannot re-fire the alert that caused it.
  it('starts the served model again on a rotation', () => {
    const w = createWatch();
    expect(w.model('m-1')).toBeNull();
    w.rotated();
    expect(w.model('m-2')).toBeNull();
  });
  // Owner, 2026-12-13 and 2026-12-15: only money stops a task's work. Neither the legs it runs nor the tokens it reads are
  // money: both are counted for its row, a checkpoint ask's tokens beside its leg's and never as one more leg.
  it('counts a task’s legs and tokens, every run of it, and says nothing to stop it', () => {
    const kept: (readonly [number, number])[] = [];
    const w = createWatch({ legs: 11, weighted: 2_900_000, kept: (now) => kept.push([now.legs, now.weighted]) });
    w.leg(spent(40_000_000));
    w.rotated();
    w.ask(spent(10));
    w.leg(spent(1));
    expect(kept).toEqual([[12, 42_900_000], [12, 42_900_010], [13, 42_900_011]]);
  });
});
