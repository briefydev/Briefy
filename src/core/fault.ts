// **What failed, why, and what to do now** (task row 117), said where the failure is made: the code that failed knows
// what happened, and a screen that read it back off the words could only guess. The words still travel as they were
// written — the store, the logs and every reader of them (`cause.ts`, the offline resend, the stats) read what they
// always read — and the Fault rides beside them, on the event or the result that carries them. A screen draws it as it
// came (`harness/fault.ts faultOf`); words that came with none are said as they are.
import { z } from 'zod';
import { err, type Result } from './result.js';

export const faultSchema = z.object({
  /** What failed, as a title: `Couldn't push the branch`. */
  what: z.string(),
  /** Why, in a plain sentence; '' where the title says it all. */
  why: z.string(),
  /** What to do now — a command, a key, a step; '' where there is nothing to do. */
  next: z.string(),
  /** What resolves it, exactly (task row 118): a line to send — one of Briefy's commands with all it takes, or a shell
   *  line as `!cmd` — or your own line again; null where nothing exact is known. */
  fix: z.union([z.object({ line: z.string() }), z.object({ again: z.literal(true) }), z.null()]),
});
export type Fault = z.infer<typeof faultSchema>;

/** The step of a failure that may well go through next time: your line again, or on a task's card its `/resume`. */
const AGAIN = 'Send it again';
export const tryAgain = (what: string, why: string): Fault => ({ what, why, next: AGAIN, fix: { again: true } });
/** A CLI's session that closed before it answered: the chat's (`providers/`) or a worker's (`workers/`). */
export const SESSION_ENDED = tryAgain('The model’s session ended', 'Its program closed before it answered.');

/** **A failed result with the fault its maker said it in**: the words stay the error, the fault rides beside them, and
 *  every hand-off that passes the result on as it is passes both. Words made again elsewhere are new words, with none. */
export const faulted = (error: string, fault: Fault | undefined): Result<never, string> => {
  if (fault === undefined) return err(error);
  const failed: { readonly ok: false; readonly error: string; readonly fault: Fault } = { ok: false, error, fault };
  return failed;
};
/** A fault as the optional field an event or a line carries it in: none where its maker knew none. */
export const withFault = (fault: Fault | undefined): { readonly fault?: Fault } => (fault === undefined ? {} : { fault });
export const faultIn = (r: Result<unknown, string>): Fault | undefined => (r.ok || !('fault' in r) ? undefined : faultSchema.safeParse(r.fault).data);
