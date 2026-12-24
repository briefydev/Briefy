// **The window between `task.done` and the verdict** (play-test, 2026-09-30): task #1 was merged a few seconds before
// its review found two must-fix, and goal g1 read `done — merge it` while the fix its last review filed was still to
// come. Every road that ends in a verdict, a waiver or a review row of its own is held here until it has; a road
// that throws lets go all the same. Held by each road, not flagged: a fix's re-check and a fresh review may hold one task.
import { createClaims } from '../core/claims.js';
import { toError } from '../core/result.js';

export type Flight = {
  /** Hold these tasks while the road runs, and tell `settled` about each once it has let go. */
  readonly fly: (ids: readonly string[], road: () => Promise<void>) => void;
  /** Track feedback from an admitted road through shutdown, without holding task ids. */
  readonly track: (work: Promise<void>) => void;
  readonly reviewing: (taskId: string) => boolean;
  /** Run a completion now, or coalesce it with those waiting for this task's last held road. */
  readonly dispatch: (taskId: string, done: () => void) => void;
  /** The review loop stopped: a road still out ends with it. Boot shuts the store right after (`boot.ts bootFront`),
   *  so what such a road throws from here is the stop's, never a failure to crash on (e64 red on main's CI every run
   *  from 2026-10-31: a judge's answer came after the stop and the road read the shut store). */
  readonly stop: () => void;
  /** Stop admission and await roads, completion callbacks and their tracked feedback. Shared by repeated calls. */
  readonly drain: () => Promise<void>;
};

export const createFlight = (settled?: (taskId: string) => void): Flight => {
  const out = createClaims();
  const waiting = new Map<string, () => void>();
  const roads = new Set<Promise<void>>();
  const land = (id: string, road: unknown): void => {
    if (out.drop(id, road)) {
      const done = waiting.get(id);
      waiting.delete(id);
      done?.();
    }
    settled?.(id);
  };
  let stopped = false;
  let draining: Promise<void> | undefined;
  const track = (work: Promise<void>): void => {
    const held = work.catch((cause: unknown) => {
      if (!stopped) throw cause;
    }).finally(() => { roads.delete(held); });
    roads.add(held);
  };
  const stop = (): void => {
    stopped = true;
    waiting.clear();
  };
  return {
    fly: (ids, road) => {
      if (stopped) return;
      const hold = {}; // its own, so one road flown twice is two holds
      for (const id of ids) out.take(id, hold);
      let work: Promise<void>;
      try { work = road(); } catch (cause: unknown) { work = Promise.reject(toError(cause)); }
      track(work.finally(() => {
        for (const id of ids) land(id, hold);
      }));
    },
    track,
    reviewing: out.has,
    dispatch: (taskId, done) => {
      if (stopped) return;
      if (out.has(taskId)) waiting.set(taskId, done);
      else done();
    },
    stop,
    drain: () => {
      stop();
      return draining ??= (async () => {
        while (roads.size > 0) await Promise.all([...roads]);
      })();
    },
  };
};
