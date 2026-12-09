// A process tree, killed whole: one way for each caller that starts one detached — a heavy check's sh and the runner
// under it (`check-lane.ts`), a dev server's npm → node → esbuild (`pr-app.ts`).
import { attempt } from '../core/result.js';
import { sleep } from '../core/time.js';

export { killGroup } from '../core/shell.js';

/** How often a group sent SIGKILL is looked for again, and how many looks it gets to go: a group that never goes (a
 *  process stuck in the kernel) must not hold the next check's lane for ever. **A count of looks, never a clock**
 *  (2026-10-28): a 5 s clock ran out on a loaded machine after a handful of starved looks, and the next check had the
 *  lane while the last one's group was still there (check-lane.test, 2 of 14 full runs). */
const GONE_POLL_MS = 20;
const GONE_LOOKS = 250;

/** Resolves once nothing is left of the process group `pid` leads — the runner under sh and what it started — or after
 *  `looks` looks for it. A pid that leads no group (a jail made none) is gone at once. */
export const groupGone = async (pid: number, looks = GONE_LOOKS): Promise<void> => {
  for (let i = 0; i < looks && attempt(() => process.kill(-pid, 0)).ok; i += 1) await sleep(GONE_POLL_MS);
};
