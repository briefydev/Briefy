// **What failed, why, and what to do now** (task row 117), said where the failure is made: the code that failed knows
// what happened, and a screen that read it back off the words could only guess. The words still travel as they were
// written — the store, the logs and every reader of them (`cause.ts`, the offline resend, the stats) read what they
// always read — and the Fault rides beside them, on the event or the result that carries them. A screen draws it as it
// came (`harness/fault.ts faultOf`); words that came with none are said as they are.
import { z } from 'zod';
import type { Result } from './result.js';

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
  /** The reason is a list of its maker's own to choose from: the conversation folds none of it away. */
  whole: z.literal(true).optional(),
});
export type Fault = z.infer<typeof faultSchema>;

/** The step of a failure that may well go through next time: your line again, or on a task's card its `/resume`. */
const AGAIN = 'Send it again';
export const tryAgain = (what: string, why: string): Fault => ({ what, why, next: AGAIN, fix: { again: true } });
/** A CLI's session that closed before it answered: the chat's (`providers/`) or a worker's (`workers/`). */
export const SESSION_ENDED = tryAgain('The model’s session ended', 'Its program closed before it answered.');

/** **What ended a vendor's call**, set where the vendor says it as data — a status, a code, an event of its protocol —
 *  and never read back off its words, which a file or a test the work is about can hold too.
 *  - `offline`: no answer came, so the same call may go through once the network is back.
 *  - `capacity`: the model has no room now; the login is fine.
 *  - `login`: the login or key was refused.
 *  - `limit`: a plan's window is shut and opens again by itself, at `resetsAt` where that is known.
 *  - `spent`: a plan's shared usage is gone, and its vendor asks that nothing more is sent on it until its owner looks.
 *  - `remote`: git or `gh` failed on what the remote did; whether it can be reached is asked, never read from the words.
 *  - `sandbox`: a worker started with no sandbox may not run so here; the same start is made again in the sandbox,
 *    and its task's row says `why`. */
const CAUSES = ['offline', 'capacity', 'login', 'limit', 'spent', 'remote', 'sandbox'] as const;
const causeSchema = z.object({ kind: z.enum(CAUSES), resetsAt: z.number().nullable().optional(), why: z.string().optional() });
export type Cause = z.infer<typeof causeSchema>;
/** What rides beside a failure's words: how to say it, and what ended it. Each is absent where its maker did not know. */
export type Known = { readonly fault?: Fault | undefined; readonly cause?: Cause | undefined };

/** **A failed result with what its maker knew of it**: the words stay the error, the fault and the cause ride beside
 *  them, and every hand-off that passes the result on as it is passes all three. Words made again elsewhere are new
 *  words, with neither. */
export const faulted = (error: string, { fault, cause }: Known): Result<never, string> => {
  const failed: { readonly ok: false; readonly error: string } & Known = { ok: false, error, ...withFault(fault), ...withCause(cause) };
  return failed;
};
/** `Known` with only what is there: what an event of exact optional fields takes. */
export type Caused = { readonly fault?: Fault; readonly cause?: Cause };
/** A fault, or a cause, as the optional field an event or a line carries it in: none where its maker knew none. */
export const withFault = (fault: Fault | undefined): { readonly fault?: Fault } => (fault === undefined ? {} : { fault });
export const withCause = (cause: Cause | undefined): { readonly cause?: Cause } => (cause === undefined ? {} : { cause });
export const causeIn = (r: Result<unknown, string>): Cause | undefined => (r.ok || !('cause' in r) ? undefined : causeSchema.safeParse(r.cause).data);
export const faultIn = (r: Result<unknown, string>): Fault | undefined => (r.ok || !('fault' in r) ? undefined : faultSchema.safeParse(r.fault).data);
