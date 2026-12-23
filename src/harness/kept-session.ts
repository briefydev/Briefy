// **A task's saved session, read off its row** (5a, 2026-10-29; decision 22, 2026-11-16): what reopening it needs, and
// whether a finished task still keeps it for its review's findings. Its own file so the runner (`reopen.ts`), the review
// loop (`fix-line.ts`) and the checkout give-back (`reclaim.ts`) read one shape without importing one another.
import { z } from 'zod';
import { attempt } from '../core/result.js';
import type { TaskRow } from '../memory/store.js';

const keptShape = z.object({ adapter: z.string(), model: z.string().nullable(), workerId: z.string(), home: z.string(), cwd: z.string(), session: z.string(), why: z.string(), basis: z.object({ request: z.string(), told: z.number(), brief: z.string() }).optional() });
/** What reopening a task's session needs: the CLI and model it ran on, the worker whose home holds its transcript, the
 *  session and its checkout, and why it stopped. Its context is the CLI's own to keep small: it compacts the session. */
export type Kept = z.infer<typeof keptShape>;

export const keptOn = (text: string): Kept | null => {
  const parsed = attempt(() => keptShape.safeParse(JSON.parse(text)));
  return parsed.ok && parsed.value.success ? parsed.value.data : null;
};

/** Why a session is kept at a successful finish: the review's findings come back into it (decision 22). */
export const AWAITING_FEEDBACK = 'awaiting feedback';
/** The saved pause whose tells after its accepted cursor never reached a leg. */
export const CLOSING_TELLS = 'new instructions arrived while its worker was closing';
export const REVIEW_FEEDBACK = 'review feedback', NOT_CONTINUED = `${REVIEW_FEEDBACK} could not continue`;
/** How long a finished task keeps its checkout for its review's findings to come back into its session
 *  (`reclaim.ts awaitsFeedback`): past a session review's own 15-minute limit and its slot wait. A verdict later than
 *  this finds the checkout gone and files a fix task, as before; the bound keeps the disk from filling (2026-10-20). */
export const SESSION_HOLD_MS = 3_600_000;

/** A finished task's session, kept for its review, in the checkout the task still has. */
export const feedbackKept = (row: Pick<TaskRow, 'reopen' | 'worktree'>): boolean => {
  const kept = keptOn(row.reopen ?? '');
  return kept?.why === AWAITING_FEEDBACK && kept.cwd === row.worktree;
};

/** Findings a verdict sent to that session and nobody has taken up: said on the row before the tell (`fix-line.ts
 *  fixInSession`), or stopped by a shutdown before it — and gone once the task runs again, its legs writing the row. */
export const feedbackOwed = (row: Pick<TaskRow, 'state' | 'lastAction'>): boolean =>
  row.state === 'done' && [`${REVIEW_FEEDBACK} pending`, `${REVIEW_FEEDBACK} stopped`].some((said) => row.lastAction.startsWith(said));
