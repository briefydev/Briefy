// What a stopped chat turn left in the checkout, by git's count: true whoever changed the files, the turn or anyone else.
import { daemonGit } from './daemon-git.js';
import { plural } from '../core/words.js';
import { log } from '../core/log.js';

/** A warm `git status` of a large checkout answers in well under a second; one still running at this bound is killed and
 *  says nothing. Nothing waits on it: the stop is said first, and this line follows. */
const DIFFER_MS = 2000;

const differing = async (cwd: string, say: (text: string) => void, ms: number): Promise<void> => {
  const read = await daemonGit(cwd, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all'], { timeout: ms });
  const n = read.ok ? read.value.split('\n').filter((line) => line.trim() !== '').length : 0;
  if (n > 0) say(`${plural(n, 'file')} in your checkout ${n === 1 ? 'differs' : 'differ'} from its last commit`);
};

/** **How many files in `cwd` differ from its last commit**, said through `say`: changed, staged, removed or new. Zero, no
 *  repository, or a read that fails or runs past `ms` says nothing. Never rejects: a `say` that throws, as an emit does
 *  when the store cannot write, is logged, and a note about files never reaches the crash handler. */
export const sayDiffering = async (cwd: string | undefined, say: (text: string) => void, ms: number = DIFFER_MS): Promise<void> => {
  if (cwd === undefined) return;
  await differing(cwd, say, ms).catch((e: unknown) => { log(`the files a stop left in ${cwd} were not said: ${e instanceof Error ? e.message : String(e)}`); });
};
