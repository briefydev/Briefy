// What Briefy itself keeps in the temp folder for a moment: in the folder that is closed to every sandbox (`jail-turn.ts`),
// each in one named after the process that uses it, whose end lets it go (`harness/turn-scratch.ts`).
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { log } from '../core/log.js';
import { tryCatch } from '../core/result.js';
import { readyTurns, turnsFolder, usersFolder } from './jail-turn.js';

export const PRIVATE = 0o700;
/** What `mkdtemp` adds to a name. */
const RANDOM = 'XXXXXX';
/** How a folder is named that may outlive its process. */
export const OUTLIVES = 'kept-';

/** The closed folder as the temp folder is spelled, or null where there is none. */
export const closedTemp = async (): Promise<string | null> => (await readyTurns()) ? join(tmpdir(), basename(turnsFolder())) : null;

let said = false;
/** Said once, and never over a client's screen. */
const unclosed = (): void => {
  if (!said && !process.stderr.isTTY) log(`Briefy's own temporary files lie in ${tmpdir()} itself: the folder it keeps for them there could not be used`);
  said = true;
};

type Kept = {
  /** Whether the folder may have this path, which leaves out the name to be short; where not, it lies in the temp folder itself. */
  readonly fits?: (dir: string) => boolean;
  /** It may be in use after this process has ended, so it goes only once nothing has touched it for a week. */
  readonly outlives?: true;
};
/** One in the closed folder: null where that cannot be had, false where its path would not do. */
const inClosed = async (name: string, { fits, outlives }: Kept): Promise<string | false | null> => {
  const closed = await closedTemp();
  if (closed === null) return null;
  const at = join(closed, `${outlives === true ? OUTLIVES : `${String(process.pid)}-`}${fits === undefined ? `${name}-` : ''}`);
  if (fits?.(`${at}${RANDOM}`) === false) return false;
  const made = await tryCatch(() => mkdtemp(at));
  return made.ok ? made.value : null;
};
/** **A new folder of Briefy's own**, for the user alone: closed to every sandbox, or beside the others in the temp folder where
 *  that cannot be. Who asks removes it. */
export const ownTemp = async (name: string, kept: Kept = {}): Promise<string> => {
  const made = await inClosed(name, kept);
  if (typeof made === 'string') return made;
  if (made === null) unclosed();
  return mkdtemp(join(tmpdir(), `briefy-${name}-`));
};

/** A folder with nothing in it, the same at every call: a CLI keeps a record of each folder it was started in. */
export const emptyTemp = async (): Promise<string> => {
  const closed = await closedTemp();
  if (closed === null) return tmpdir();
  const at = join(closed, 'empty');
  await tryCatch(() => mkdir(at, { mode: PRIVATE }));
  return (await usersFolder(at)) === null ? tmpdir() : at;
};
