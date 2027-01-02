// **A name no other writer can take between a look and its use**: each name is taken by an act that fails where one is
// there already (a file made only where none is, a hard link, a folder made), and the next is tried where it does. Never
// looked at and then used: two writers in one clock tick, or in two processes, would both find the same name free.
import { constants } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { attempt, err, ok, tryCatch, type Result } from './result.js';

/** How many names are tried: past this many, what holds them is no race, and is said. */
const NAMES = 100;
const codeIn = (e: NodeJS.ErrnoException): string => e.code ?? '';
const allTaken = (nameAt: (n: number) => string): Error => new Error(`${nameAt(0)} and the ${String(NAMES - 1)} names after it are all taken`);

/** The first of `nameAt(0)`, `nameAt(1)`, … that `take` takes; `take` fails with EEXIST on a name already there. */
export const firstFree = async (nameAt: (n: number) => string, take: (at: string) => Promise<unknown>): Promise<Result<string, Error>> => {
  for (let n = 0; n < NAMES; n += 1) {
    const at = nameAt(n), took = await tryCatch(() => take(at));
    if (took.ok) return ok(at);
    if (codeIn(took.error) !== 'EEXIST') return err(took.error);
  }
  return err(allTaken(nameAt));
};
/** `firstFree` for a caller that cannot wait; what `take` does to the disk is the caller's own call. */
export const firstFreeSync = (nameAt: (n: number) => string, take: (at: string) => unknown, n = 0): Result<string, Error> => {
  if (n === NAMES) return err(allTaken(nameAt));
  const at = nameAt(n), took = attempt(() => take(at));
  if (took.ok) return ok(at);
  return codeIn(took.error) === 'EEXIST' ? firstFreeSync(nameAt, take, n + 1) : err(took.error);
};

/** `nameAt` of a name kept beside others: the name itself, then the name with `stamp`, then with `stamp` and a count. */
export const besideNames = (name: string, stamp: string) => (n: number): string => (n === 0 ? name : `${name}.${stamp}${n === 1 ? '' : `.${String(n)}`}`);

/** `from` moved to `at` only where nothing is there: `at` is held first by an empty file made only where none is (O_EXCL),
 *  and `from` renamed onto that file of its own in one step, a link as itself. Nothing is removed but that holder, where the
 *  rename fails; a crash between the two leaves the holder empty and `from` where it was. */
export const moveOnto = (from: string) => async (at: string): Promise<void> => {
  await (await open(at, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW)).close();
  const moved = await tryCatch(() => rename(from, at));
  if (moved.ok) return;
  await rm(at, { force: true });
  throw moved.error;
};
