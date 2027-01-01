// **A stop you asked for, kept in the home** (the first-time walk, 2026-11-28). `briefy stop --force` stopped the daemon
// and the window still open started a new one three seconds later: a window starts a daemon that misses three knocks
// (`revive.ts`), which is right after a crash and wrong after a stop on purpose. The daemon leaves this one file as it
// goes on your word (`harness/daemon-stop.ts`), and the daemon that next listens takes it away (`daemon.ts`) — so it is
// there exactly while Briefy is stopped because you said so. Every window reads it when its knock finds no daemon,
// whenever that is: nothing has to reach a window in time, and one that was asleep or mid-reconnect at the stop reads
// the same fact as one that was watching. A restart, an update, a crash and a kill from outside leave none.
import { rm, stat } from 'node:fs/promises';
import { paths } from './paths.js';
import { tryCatch } from './result.js';
import { writeWhole } from '../core/paths.js';
import { BY_A_RESTART, BY_YOUR_STOP } from './words.js';

/** What a knock answers where Briefy was stopped on purpose and nothing asked it to start (`revive.ts`, `host.ts`). */
export const STOPPED_ON_PURPOSE = 'Briefy was stopped on purpose';

/** `briefy socket --knock`: a window already open on another machine asking again (`host.ts`) — the daemon is found
 *  or started there as ever, but not where it was stopped on purpose. */
export const KNOCK = '--knock';

/** A home that cannot be written keeps no record, and its windows start Briefy again as after a crash. Each is a
 *  promise: the daemon's loop holds for no file call (`daemon-loop.test.ts`). */
export const markStopped = async (file: string = paths.stopped): Promise<void> => {
  await tryCatch(() => writeWhole(file, `${new Date().toISOString()}\n`));
};
export const clearStopped = async (file: string = paths.stopped): Promise<void> => {
  await tryCatch(() => rm(file, { force: true }));
};
export const stoppedOnPurpose = async (file: string = paths.stopped): Promise<boolean> => (await tryCatch(() => stat(file))).ok;
/** How the last daemon went, in the pause word for the work it left running: read before the mark is taken away. */
export const lastWent = async (file: string = paths.stopped): Promise<string> => ((await stoppedOnPurpose(file)) ? BY_YOUR_STOP : BY_A_RESTART);
