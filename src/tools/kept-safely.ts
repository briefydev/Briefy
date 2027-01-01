// The copies `^Z` needs, kept and settled around a command so that nothing of theirs fails the command or its card: a
// file the user locked or cannot read is a reason the copy says, never an error of the permission answer or the result.
import { log } from '../core/log.js';
import { err, tryCatch, type Result } from '../core/result.js';
import { settleSnap, takeSnap, type Snap } from '../harness/snapshot.js';

/** The project kept before a line runs, or why it was not: a throw while keeping is one more reason. */
export const snapTaken = async (cwd: string): Promise<Result<Snap, string>> => {
  const taken = await tryCatch(() => takeSnap(cwd));
  return taken.ok ? taken.value : err(`the copy failed: ${taken.error.message}`);
};

/** What the line changed, settled after it, or 0 where settling threw: the answer then says no `^Z` of it, the log keeps
 *  why, and the chat shows that this line has no `^Z`, as a copy that could not be kept is shown. */
export const snapSettled = async (...args: Parameters<typeof settleSnap>): Promise<number> => {
  const [, command, turn] = args;
  const settled = await tryCatch(() => settleSnap(...args));
  if (settled.ok) return settled.value;
  log(`snapshot: settling “${command}” failed: ${settled.error.message}`);
  turn.bus.emit({ type: 'turn.unmodeled', turnId: turn.turnId, kind: 'no copy', text: `^Z cannot put back what “${command}” changed: ${settled.error.message}` });
  return 0;
};
