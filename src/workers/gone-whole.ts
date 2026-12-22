// **A folder of task checkouts removed whole, their git with them**: `/repo remove`, the sweeps of checkouts whose repo
// is gone, a gone folder's checkouts you said delete. Each checkout under it goes through the one keep step
// (`ignored-aside.ts keptThrough`) first. The walk that finds them stops at each checkout, and reads names alone.
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { log } from '../core/log.js';
import { removeTree } from '../core/files.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { coded, cutRecorded, keptThrough, toLog, type Said } from './ignored-aside.js';

/** How many folders a look for checkouts under one folder opens before it stops and says so. */
const FOLDERS_MAX = 10_000;

/** A task checkout: a folder holding a `.git`, or one Briefy cut whose record says it never saw it go — a removal
 *  stopped partway, its `.git` among the first files gone. */
const isCheckout = async (at: string, names: readonly string[]): Promise<boolean> =>
  names.includes('.git') || (await cutRecorded(at));

/** The checkouts under `dir`, not looked into, never through a link. */
const checkoutsUnder = async (dir: string): Promise<Result<readonly string[], Error>> => {
  const found: string[] = [], pending = [dir];
  for (let at = pending.pop(), opened = 0; at !== undefined; at = pending.pop(), opened += 1) {
    if (opened >= FOLDERS_MAX) return err(new Error(`more than ${String(FOLDERS_MAX)} folders under ${dir} were looked through for checkouts`));
    const entries = await tryCatch(() => readdir(at, { withFileTypes: true }));
    if (!entries.ok) return entries;
    if (await isCheckout(at, entries.value.map((e) => e.name))) found.push(at);
    else pending.push(...entries.value.filter((e) => e.isDirectory()).map((e) => join(at, e.name)));
  }
  return ok(found);
};

/** **A folder of task checkouts removed whole, their git with them** (`/repo remove`, the sweeps of checkouts whose
 *  repo is gone, a gone folder's checkouts you said delete): through the keep step (`keptThrough`), as `cut.ts removed`
 *  is for one git still knows. Where something could not be kept, or the folder could not be removed, it stays and the
 *  reason is handed back for the caller to say. A link goes as itself. */
export const goneWhole = async (dir: string, said: Said): Promise<Result<unknown, Error>> => {
  const at = await tryCatch(() => lstat(dir));
  if (!at.ok) return coded(at.error, 'ENOENT') ? ok(null) : at;
  const found = at.value.isDirectory() ? await checkoutsUnder(dir) : ok([]);
  if (!found.ok) return found;
  return keptThrough(found.value, said, () => tryCatch(() => removeTree(dir)));
};

/** Removed whole by a sweep no task or row asked for (`goneWhole`): what was kept, and why it stays, said to the log. */
export const sweptWhole = async (dir: string): Promise<boolean> => {
  const gone = await goneWhole(dir, toLog);
  if (!gone.ok) log(`${dir} was not removed: ${gone.error.message}`);
  return gone.ok;
};
