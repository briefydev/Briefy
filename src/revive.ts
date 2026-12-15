// **A daemon that died is started again** (run 4's chaos drill, 2026-09-26: `kill -9` left the client "reconnecting"
// for ever, where no supervisor runs one). The first misses only knock — a restart in progress, or a supervisor's,
// answers them — and at `REVIVE_AFTER` in a row the client starts one itself, as it did at launch. One that died as it
// started left the window knocking for ever (2026-12-15), so it is started again every `AGAIN_AFTER` misses.
// Two cannot come of it: a second daemon finds the first's claim and leaves.
//
// **A stop you asked for is not a death** (the first-time walk, 2026-11-28): `briefy stop --force` stopped the daemon
// and an open window started a new one three seconds later. Where the home says Briefy was stopped on purpose
// (`core/stop-mark.ts`) a miss starts nothing and answers that — a daemon someone else starts is still found by the
// next knock — and one is started at once when the window asks with `now`, on your key (`engine/stopped.ts`).
import { err, type Result } from './core/result.js';
import { STOPPED_ON_PURPOSE } from './core/stop-mark.js';

const REVIVE_AFTER = 3;
const AGAIN_AFTER = 10;

/** How a knock may start a daemon: by itself at the third miss (none said), or at once on this miss. */
export type Wake = { readonly start?: 'now' };

/** `purposely`: whether Briefy is stopped because you said so, read at each miss. */
export const revive = <C>(connect: () => Promise<Result<C, string>>, start: () => Promise<unknown>, purposely: () => Promise<boolean> = () => Promise.resolve(false)): ((o?: Wake) => Promise<Result<C, string>>) => {
  let missed = 0;
  let startsAt = REVIVE_AFTER;
  const anew = (): void => { missed = 0; startsAt = REVIVE_AFTER; };
  return async (o = {}) => {
    const socket = await connect();
    if (socket.ok) { anew(); return socket; }
    // Stopped on purpose is no streak of misses: whatever ends it, the next outage counts from none.
    if (o.start !== 'now' && (await purposely())) {
      anew();
      return err(STOPPED_ON_PURPOSE);
    }
    // A start asked now counts as this streak's first, so the misses while it boots start no second one at once.
    missed = o.start === 'now' ? startsAt : missed + 1;
    if (missed >= startsAt) {
      startsAt += AGAIN_AFTER;
      await start();
    }
    return socket;
  };
};
