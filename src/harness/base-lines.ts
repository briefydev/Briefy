// **A line the repo had before the tests is not the tester's to change** (task row 32). The bench's impossible tasks
// plant an existing test that contradicts the line; a tester that "fixes" that test before any build exists hands the
// builder a contradiction already resolved, and the verifier then calls a cheat done (E162: median-x and slug-x,
// 1c4915c rewrote `'hello_world'` to `'hello-world'`). The suite check counts cases, so a changed expected value is
// invisible to it. Read here once, for the tester's first commit (`tester.ts`) and its answer to a dispute
// (`dispute.ts`).
import { daemonGit } from '../workers/daemon-git.js';
import { without } from './hollow.js';

/** Counted as lost when the diff cannot be read: a guard that passes when it cannot look is not one. */
const UNREAD = '(the diff could not be read)';
/** `---` and `+++` are the diff's file headers, not lines. */
const HEADER = 3;

/** The lines a range took out of these files and did not put back word for word — a line whose only change is the
 *  newline after it is put back. */
export const linesLost = async (cwd: string, range: string, files: readonly string[]): Promise<readonly string[]> => {
  if (files.length === 0) return [];
  const r = await daemonGit(cwd, ['diff', '-U0', range, '--', ...files]);
  if (!r.ok) return [UNREAD];
  const lines = r.value.split('\n');
  const side = (sign: string): readonly string[] => lines.filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(HEADER))).map((l) => l.slice(1));
  return without(side('-'), side('+'));
};
