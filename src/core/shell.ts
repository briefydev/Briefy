import type { ChildProcess } from 'node:child_process';
import { endedGroup } from '../pid.js';
import { attempt } from './result.js';
import { sleep } from './time.js';

// One way to put a string into a POSIX shell word (R7): the codex launcher script and the pseudo-terminal's
// util-linux `script -c` line both need it, and each had been spelling it.
export const quoted = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;

const gone = (error: Error): boolean => 'code' in error && error.code === 'ESRCH';
const denied = (error: Error): boolean => 'code' in error && error.code === 'EPERM';

/** Signal and fallback are synchronous; only a refused group needs a process-table proof from the caller. */
const signalGroup = (child: ChildProcess, signal: NodeJS.Signals): { readonly error: Error; readonly pid: number } | null => {
  const { pid } = child;
  if (pid === undefined) return null;
  const group = attempt(() => process.kill(-pid, signal));
  if (group.ok) return null;
  if (!gone(group.error)) return { error: group.error, pid };
  if (child.exitCode === null && child.signalCode === null) {
    const direct = attempt(() => process.kill(pid, signal));
    if (!direct.ok && !gone(direct.error)) throw direct.error;
  }
  return null;
};

/** `child`'s whole process group, sent `signal`: sh alone dies and leaves its runner behind (2026-10-14: vitest fork
 *  workers lived on under pid 1 after the 15-minute cap, one for 120 CPU minutes). Where no group was made — inside a
 *  seatbelt jail, which refuses one — `child` alone is sent it, so the signal still reaches it; never once it has
 *  exited, when that pid may be another's. A group is still addressed at its leader's exit to end surviving children.
 *  Unexpected group or fallback failures are thrown; an absent target or a proven zombie-only group is harmless. */
export const killGroup = async (child: ChildProcess, signal: NodeJS.Signals): Promise<void> => {
  const refused = signalGroup(child, signal);
  if (refused !== null && !(denied(refused.error) && await endedGroup(refused.pid))) throw refused.error;
};

/** How often a group sent SIGKILL is looked for again, and how many looks it gets to go: a group that never goes (a
 *  process stuck in the kernel) must not hold the next check's lane for ever. A count of looks, never a clock: a clock
 *  runs out on a loaded machine after a handful of starved looks, while the group is still there. */
const GONE_POLL_MS = 20;
const GONE_LOOKS = 250;

/** Resolves once nothing is left of the process group `pid` leads — the runner under sh and what it started — or after
 *  `looks` looks for it. A pid that leads no group (a jail made none) is gone at once. */
export const groupGone = async (pid: number, looks = GONE_LOOKS): Promise<void> => {
  for (let i = 0; i < looks && attempt(() => process.kill(-pid, 0)).ok; i += 1) await sleep(GONE_POLL_MS);
};
