import { describe, expect, it, vi } from 'vitest';
import { checkpointLimit, KILL, WORKER } from '../core/budgets.js';
import { createWatch, overItsCap, type Spent } from './watch.js';

const MILLION = 1_000_000;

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
  it('alerts on a poisoned trajectory and on a worker stuck on one failure', () => {
    const w = createWatch();
    expect(w.text("You're absolutely right, I will")).toBeNull();
    expect(w.text('you are completely correct')?.kind).toBe('trajectory');
    const s = createWatch();
    for (let i = 1; i < KILL.stuckRepeats; i += 1) expect(s.failure('tests time out')).toBeNull();
    expect(s.failure('tests time out')?.kind).toBe('kill');
    expect(s.failure('a new error')).toBeNull();
  });
  it('kills over the leg cap', () => {
    const w = createWatch();
    for (let i = 0; i < KILL.maxLegs; i += 1) expect(w.leg(spent(10))).toBeNull();
    expect(w.leg(spent(10))?.detail).toContain('leg cap');
  });
  // A row's stop is read back in the one spelling the kill writes (the owner, 2026-10-15).
  it('writes the legs a stop ran and its cap in the kill, read back as a cap stop, and nothing off other words', () => {
    const w = createWatch(3);
    for (let i = 0; i < 3; i += 1) w.leg(spent(10));
    const detail = w.leg(spent(10))?.detail ?? '';
    expect([detail.includes('4 legs: over the 3-leg cap'), overItsCap(detail), overItsCap('stopped: the tests time out')]).toEqual([true, true, false]);
  });
  // S110: #250 died at the cap with nothing committed. Two legs short of it, the next input says so.
  it('tells the worker to save its files once it is two legs from the cap, and not before', () => {
    for (const cap of [KILL.maxLegs, 5]) {
      const w = createWatch(cap);
      for (let i = 0; i < cap - KILL.capWarnLegs - 1; i += 1) w.leg(spent(10));
      expect(w.nearCap()).toBe('');
      w.leg(spent(10));
      expect(w.nearCap()).toContain('save what you have to disk now');
    }
    expect(KILL.capWarnLegs).toBe(2);
    // The token budget too (Dependable, part 15): a sixth of it a leg, the fourth leg leaves two legs' worth.
    const SIXTHS = 6;
    const t = createWatch();
    for (let i = 0; i < SIXTHS / 2; i += 1) t.leg(spent(KILL.maxTaskTokens / SIXTHS));
    expect(t.nearCap()).toBe('');
    t.leg(spent(KILL.maxTaskTokens / SIXTHS));
    expect(t.nearCap()).toContain(`of this task's ${String(KILL.maxTaskTokens)} weighted tokens are spent: save what you have to disk now and return a checkpoint`);
  });
  // The push (27.1 row 1.34). Nothing used to read the gauge until the worker chose to checkpoint.
  it('asks for a rotation the first time the context passes the ceiling, once a leg', () => {
    const w = createWatch();
    const limit = checkpointLimit(MILLION);
    expect(limit).toBe(WORKER.checkpointTokens);
    expect(w.context(limit, limit)).toBeNull();
    const alert = w.context(limit + 1, limit);
    expect(alert?.kind).toBe('ceiling');
    expect(alert?.detail).toContain(String(limit));
    // The gauge is read from a log that repeats itself: one handover asked for, not one per line.
    expect(w.context(limit * 2, limit)).toBeNull();
    w.leg(spent(limit * 2));
    expect(w.context(limit + 1, limit)?.kind).toBe('ceiling');
  });
  it('counts tool calls in place of a gauge only while the adapter reports none', () => {
    const blind = createWatch();
    for (let i = 0; i < WORKER.checkpointTools; i += 1) expect(blind.context(null, checkpointLimit(MILLION))).toBeNull();
    expect(blind.context(null, checkpointLimit(MILLION))?.kind).toBe('ceiling');
    const gauged = createWatch();
    expect(gauged.context(1, checkpointLimit(MILLION))).toBeNull();
    for (let i = 0; i < WORKER.checkpointTools * 2; i += 1) expect(gauged.context(null, checkpointLimit(MILLION))).toBeNull();
  });
  it('asks for no rotation, by gauge or by tool count, in a bench arm with rotation off', () => {
    vi.stubEnv('BRIEFY_CHECKPOINT_TOKENS', 'off');
    try {
      const gauged = createWatch();
      expect(gauged.context(MILLION * 10, checkpointLimit(MILLION))).toBeNull();
      const blind = createWatch();
      for (let i = 0; i <= WORKER.checkpointTools * 2; i += 1) expect(blind.context(null, checkpointLimit(MILLION))).toBeNull();
    } finally { vi.unstubAllEnvs(); }
    expect(createWatch().context(WORKER.checkpointTokens + 1, checkpointLimit(MILLION))?.kind).toBe('ceiling');
  });
  // 27.1 row 1.29: a fresh `createWatch()` on every rotation made `maxLegs` a per-session cap, so a task that
  // rotated every twelve legs was unbounded — and now that the daemon asks for the rotations itself, that loop
  // has a motor. What is the *session's* starts again, so the rotation cannot re-fire the alert that caused it.
  it('carries the task caps across a rotation and starts the session ones again', () => {
    const w = createWatch();
    for (let i = 0; i < KILL.maxLegs - 1; i += 1) expect(w.leg(spent(10))).toBeNull();
    expect(w.text("you're absolutely right")).toBeNull();
    expect(w.model('m-1')).toBeNull();
    w.rotated();
    expect(w.text('you are totally right')).toBeNull();
    expect(w.model('m-2')).toBeNull();
    expect(w.leg(spent(10))).toBeNull();
    const capped = w.leg(spent(10));
    expect(capped?.detail).toContain(`${String(KILL.maxLegs + 1)} legs`);
  });
  it('starts the ceiling gauge again with the session, so a session handed over mid-leg leaves none of it behind', () => {
    // The tester's session is handed to the builder's with no leg closed between them (P10): its spent push and
    // its tool count were the builder's first leg's, which rotated early on a blind adapter and never on a gauged one.
    const limit = checkpointLimit(MILLION);
    const w = createWatch();
    expect(w.context(limit + 1, limit)?.kind).toBe('ceiling');
    w.rotated();
    expect(w.context(limit + 1, limit)?.kind).toBe('ceiling');
    const blind = createWatch();
    for (let i = 0; i < WORKER.checkpointTools; i += 1) blind.context(null, limit);
    blind.rotated();
    expect(blind.context(null, limit)).toBeNull();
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
    // Three legs, each with its push's ask: the asks are no legs, the leg after the cap trips it, and so does an ask then.
    const capped = createWatch(3);
    for (let i = 0; i < 3; i += 1) {
      expect(capped.leg(spent(10))).toBeNull();
      expect(capped.ask(spent(10))).toBeNull();
    }
    const kill = capped.leg(spent(10));
    expect(kill?.detail).toContain('4 legs: over the 3-leg cap');
    expect(capped.ask(spent(10))?.detail).toBe(kill?.detail);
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
