// **A measuring program, run on Briefy's copy of a kept file** (`kept-facts.ts`). The file is the worker's code's output,
// and a reader of such files is not run in the daemon: it runs in a jail of the same kind as the checks' whose whole
// checkout is the copy's own room, with no network. In that room it may write — a sheet of frames — and read the copy,
// and never write the copy: the bytes hashed are the bytes kept (the second read of this change, 2026-11-29: with the
// copy writable, a reader led astray by a crafted file could have rewritten it under its own fingerprint).
//
// The program is found by the daemon, on the daemon's own PATH, and run by its full path: never a name the jail's shell
// looks up, and never one standing in a folder a worker can write — Briefy's home, a scratch folder — where a planted
// `ffprobe` would say whatever suits the work it measures. Its answer is what it printed on stdout alone.
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { delimiter, isAbsolute, join, sep } from 'node:path';
import { KILL } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { ok, tryCatch } from '../core/result.js';
import { detectJailBackend, jailForCheckout, scratchDirs, type Jail } from '../workers/jail.js';
import { ranOf, runCheck } from './check-lane.js';
import type { Probe } from './kept-facts.js';

const under = (root: string, path: string): boolean => path === root || path.startsWith(`${root}${sep}`);

/** The folders of the daemon's PATH a measuring program may be taken from: full paths, outside Briefy's home and every
 *  scratch folder. */
const trusted = (): readonly string[] => (process.env['PATH'] ?? '').split(delimiter).filter((dir) => isAbsolute(dir) && ![paths.home, ...scratchDirs()].some((open) => under(open, dir)));

/** Where `program` is on this machine, or null: the first of those folders that holds it, runnable. */
const programAt = async (program: string): Promise<string | null> => {
  for (const dir of trusted()) {
    const file = join(dir, program);
    if ((await tryCatch(() => access(file, constants.X_OK))).ok) return file;
  }
  return null;
};

/** A probe that finds its program first and runs `found` on it by its full path: one not found says so. */
export const probeFound = (found: (file: string, args: readonly string[], at: Parameters<Probe>[2]) => ReturnType<Probe>): Probe => async (program, args, at) => {
  const file = await programAt(program);
  return file === null ? { ok: false, out: '', said: `${program}: not found` } : found(file, args, at);
};

/** The probe a verifier hands `keeping`: `gated` says which kind of jail this machine builds, `signal` stops it waiting
 *  or running with the gate it belongs to. It takes a lane of the machine's check queue, as every check's run does. */
export const probeIn = (gated: Pick<Jail, 'backend' | 'opened'>, signal?: AbortSignal): Probe => probeFound(async (file, args, at) => {
  // Its own sandbox stands where the check itself ran with none.
  const own = gated.opened === undefined ? ok(gated.backend) : detectJailBackend();
  if (!own.ok) return { ok: false, out: '', said: own.error };
  const jail = jailForCheckout(own.value, at.dir, { writable: [], guarded: [at.film] });
  const laned = await tryCatch(() => runCheck(at.dir, jail.wrap(file, args), { ms: KILL.verifyTimeoutMs, ...(signal === undefined ? {} : { signal }) }));
  if (!laned.ok) return { ok: false, out: '', said: laned.error.message };
  const ran = ranOf(laned.value);
  return { ok: ran.exit === 0 && !ran.killed, out: ran.stdout, said: `${ran.stderr}\n${ran.stdout}`.trim() };
});
