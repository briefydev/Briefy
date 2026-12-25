// A room's screen as the pane and the user's keys reach it, whichever program it has (`harness/rooms.ts`).
import { err, ok, type Result } from '../core/result.js';
import type { WorkerScreen } from './adapter.js';
import type { Leased } from './pool.js';
import { hasLeft } from './sandbox-move.js';

type Shown = { readonly phase: string; readonly lease: (Pick<Leased, 'leaves'> & { readonly worker: { readonly screen?: WorkerScreen | undefined } }) | null };
/** Between programs a key reaches none and is dropped quietly: refused, each one drew a line. `typed` counts the user's
 *  keys (`harness/room-study.ts`). */
export const roomScreen = (h: Shown | undefined, taskId: string, typed: () => void): Result<WorkerScreen, string> => {
  const lease = h?.lease ?? null, screen = lease?.worker.screen;
  if (h === undefined || lease === null || screen === undefined) return err(`agent #${taskId} has no screen yet`);
  const between = (): boolean => h.phase !== 'open';
  return ok({
    ...screen, live: () => between() || screen.live(), restarts: () => h.phase !== 'ended' && hasLeft(lease),
    type: (bytes) => { if (between()) return; typed(); screen.type(bytes); },
  });
};
