// A rung: one named model call a review or a check makes. The supervisor's climb over them is gone with Briefy's own
// calls; the names stay because reviews still pick a rung by name and bill it to their task.
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Once } from './answerer.js';

/** One rung: what it is called on a row, and the call it makes. */
export type Rung = { readonly name: string; readonly ask: Once };

/** **Whose money a rung's call is** (the 2026-09-22 drive, row 6). An aside is the front's own by default and
 *  belongs to no task — a spec compile, a judge, an arbiter's reading. A call made *on a task's behalf* is that
 *  task's: the one-call review (`review-call.ts`) is the only review some changes get, and booked as an aside it
 *  was money no task could see and no `/report` could name. */
export type Bill = { readonly taskId?: string; readonly taskAt?: number; readonly goalId?: string; readonly goalAt?: number; readonly role?: string; readonly request?: RequestIdentity };
