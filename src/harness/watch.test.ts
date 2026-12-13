import { describe, expect, it } from 'vitest';
import { KILL } from '../core/budgets.js';
import { createWatch, overItsCap, type Spent } from './watch.js';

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
  // Owner, 2026-12-13: only money stops a task's work. The legs it runs never do — a twelve-leg cap used to.
  it('kills no task for the legs it runs, only for its tokens', () => {
    const LEGS = 50;
    const w = createWatch();
    for (let i = 0; i < LEGS; i += 1) expect(w.leg(spent(10))).toBeNull();
    expect(w.nearCap()).toBe('');
    expect(w.leg(spent(KILL.maxTaskTokens))?.detail).toContain('over the task budget');
  });
  // A row's stop is read back in the one spelling the kill writes (the owner, 2026-10-15).
  it('reads a budget kill back as a cap stop, and nothing off other words', () => {
    const detail = createWatch().leg(spent(KILL.maxTaskTokens + 1))?.detail ?? '';
    expect([overItsCap(detail), overItsCap('handed on near its task cap'), overItsCap('stopped: the tests time out'), overItsCap('13 legs: over the 12-leg cap')]).toEqual([true, true, false, false]);
  });
  // S110: #250 died at the cap with nothing committed. Two legs' worth of tokens short of it, the next input says so.
  it('tells the worker to save its files once its tokens are two legs from the budget, and not before', () => {
    expect(KILL.capWarnLegs).toBe(2);
    // Dependable, part 15: a sixth of it a leg, the fourth leg leaves two legs' worth.
    const SIXTHS = 6;
    const t = createWatch();
    for (let i = 0; i < SIXTHS / 2; i += 1) t.leg(spent(KILL.maxTaskTokens / SIXTHS));
    expect(t.nearCap()).toBe('');
    t.leg(spent(KILL.maxTaskTokens / SIXTHS));
    expect(t.nearCap()).toContain(`of this task's ${String(KILL.maxTaskTokens)} weighted tokens are spent: save what you have to disk now and return a checkpoint`);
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
  it('carries the task token budget across a rotation', () => {
    const w = createWatch();
    expect(w.leg(spent(KILL.maxTaskTokens))).toBeNull();
    w.rotated();
    expect(w.leg(spent(1))?.detail).toContain('task budget');
  });
  // The checkpoint ask after a ceiling push is billed on the ledger: it is the leg's spend and the task's too.
  it('counts each checkpoint ask turn once in the leg it followed and the task budget, and never as a leg', () => {
    const w = createWatch();
    expect(w.leg(spent(KILL.maxTaskTokens - 2))).toBeNull();
    expect(w.ask(spent(1))).toBeNull();
    expect(w.ask(spent(1))).toBeNull();
    expect(w.ask(spent(1))?.detail).toBe(`${String(KILL.maxTaskTokens + 1)} weighted tokens spent: over the task budget — cache reads at 100%`);
    // The asks are no legs: kept on the row, only the legs count.
    const kept: number[] = [];
    const counted = createWatch({ legs: 0, weighted: 0, raw: 0, kept: (now) => kept.push(now.legs) });
    for (let i = 0; i < 3; i += 1) {
      expect(counted.leg(spent(10))).toBeNull();
      expect(counted.ask(spent(10))).toBeNull();
    }
    expect(kept).toEqual([1, 1, 2, 2, 3, 3]);
  });
  it('sums every push’s ask with its leg exactly, the weighted and the raw readings both', () => {
    const w = createWatch();
    const quarter = KILL.maxTaskTokens / 4;
    const cached = (n: number): Spent => ({ weighted: n, raw: 2 * n, cacheRatio: 1 });
    for (const turn of [w.leg, w.ask, w.leg]) expect(turn(cached(quarter))).toBeNull();
    const kill = w.ask(cached(quarter + 1));
    expect(kill?.detail).toContain(`${String(KILL.maxTaskTokens + 1)} weighted tokens spent`);
    expect(kill?.why).toBe(`${String(2 * (KILL.maxTaskTokens + 1))} tokens read in all, every cache read counted in full`);
  });
  // Row 19 (2026-09-16): the owner read "3488179 tokens spent" against a 3M budget on a task that had paid for a
  // tenth of that. The kill compares the weighted sum, says the weight, and keeps the raw sum where the transcript reads.
  it('says the budget kill in weighted tokens, names the cache weight, and carries the raw sum as why', () => {
    const w = createWatch();
    const tenth = 0.1;
    const kill = w.leg({ weighted: KILL.maxTaskTokens + 1, raw: 3 * KILL.maxTaskTokens, cacheRatio: tenth });
    expect(kill?.detail).toBe(`${String(KILL.maxTaskTokens + 1)} weighted tokens spent: over the task budget — cache reads at 10%`);
    expect(kill?.why).toContain(String(3 * KILL.maxTaskTokens));
  });
});
