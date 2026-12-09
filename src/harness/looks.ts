// A look on a timer, one at a time: a tick while one runs joins it, and the timer never keeps the daemon up. What the
// every-PR review (`pr-review.ts`) and the issue taker (`issues.ts`) each run on. Each look is marked while it runs
// under its name, so a loop it holds says whose look it was (`core/drift.ts begin`, S157).
import { begin } from '../core/drift.js';

export type Looks = { readonly tick: () => Promise<void>; readonly stop: () => void };

/** A look's wait on work outside the loop — a fetch, a `gh` call, a jailed check, the jobs thread, the front. */
export type Away = <T>(waiting: Promise<T>) => Promise<T>;

/** A look is marked only while it runs on the loop (2026-10-18, lost with the tree restored on 10-20 and put back in
 *  scale step 1): "look main-watch" was named for holds while it waited minutes on a fetch or a check, and so was every
 *  look that waits — whatever held the loop then was not theirs. It is unmarked across what it awaits through `away`,
 *  and marked again when it goes on. */
export const everyLook = (look: (away: Away) => Promise<void>, everyMs: number, name: string): Looks => {
  let running: Promise<void> | null = null;
  const tick = (): Promise<void> => {
    if (running === null) {
      let end = begin(`look ${name}`);
      let out = 0;
      const away: Away = async (waiting) => {
        if (out === 0) end();
        out += 1;
        try {
          return await waiting;
        } finally {
          out -= 1;
          if (out === 0) end = begin(`look ${name}`);
        }
      };
      running = look(away).finally(() => {
        running = null;
        end();
      });
    }
    return running;
  };
  const timer = setInterval(() => {
    void tick();
  }, everyMs);
  timer.unref();
  return { tick, stop: () => { clearInterval(timer); } };
};
