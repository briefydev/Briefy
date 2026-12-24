// What waits on you on the board, and what does not: the rows `board-model.ts` keeps out of needs you.
import { holderOf } from '../../core/limits.js';
import { afterOf, taskWord } from '../../core/words.js';
import { ASKED_AGAIN, LEFT_BEHIND } from '../../memory/short-jobs.js';
import { noMergeToOffer } from '../../core/board-row.js';
import type { TaskNode } from '../tree.js';

/** **Nothing of it waits on you** (the owner, 2026-10-29: the board said "Needs you 629"): finished work that commits
 *  nothing — an investigation that wrote no file, as a review already was — or a goal's, which lands with its goal; and a job Briefy asked
 *  again itself after a restart (`short-jobs.ts LEFT_BEHIND`), which is no failure of yours. 123 investigations, 182
 *  goal tasks and 50 such jobs stood under needs you that day. Nor does a task that changed nothing. */
export const landsElsewhere = (t: TaskNode): boolean => noMergeToOffer(t) || t.goal !== '';
/** **Its review is out** (`stage` `review`, from `review.priced` until the verdict, or the board's own word): what the
 *  review finds is not in yet, so nothing says it is ready to merge — the offer (`offer.ts`) and the card alike. */
export const reviewOut = (t: Pick<TaskNode, 'stage'>): boolean => t.stage === 'review';
/** A finished row is Briefy's own work while its review is out, while Briefy decides on it or merges it (`tree.ts inHand`), or
 *  while the merge queue lands it (`tree.ts inQueue`); else it waits on your merge. */
export const readyKind = (t: Pick<TaskNode, 'stage' | 'inQueue' | 'inHand'>): 'working' | 'landing' | 'merge' => (t.inQueue > 0 ? 'landing' : reviewOut(t) || t.inHand ? 'working' : 'merge');
/** **What a queued row waits on** (row 59): `after 131`, or `after 132+2` for three — the board's ids carry no `#`, and the
 *  word stays short so the titles keep their room. One waiting for a slot names what holds it, `plan 85% used`; '' where
 *  nothing has explained it yet. */
export const waitsOn = (t: Pick<TaskNode, 'lastAction'>): string => {
  const [first, ...more] = afterOf(t.lastAction);
  return first === undefined ? holderOf(t.lastAction) : `after ${first}${more.length === 0 ? '' : `+${String(more.length)}`}`;
};
export const nothingOfYours = (t: TaskNode): boolean => taskWord(t) === 'stopped' || taskWord(t) === 'closed' || t.summary === LEFT_BEHIND || t.summary === ASKED_AGAIN;

/** **A fix follows the work it fixes** (the owner, 2026-11-26: "Needs you 187"; 2026-12-16: "An item whose cause is gone
 *  should leave by itself"). A fix, a review or a pull request's repair (`reviewOf`) that has ended is never a row of its
 *  own under needs you: its commits are taken into its work (`round-check.ts takeFix`, `pr-fix.ts`), and that work's own
 *  row — the task, its goal, or its pull request — is the one that waits on you, saying what still stands. Once that work
 *  lands, nothing is left to wait for. Only the board reads this: the crew and `/report` keep the row. */
export const followsItsWork = (t: TaskNode): boolean => t.reviewOf !== null && ENDED.has(t.state);
/** The states a row's own clock has stopped in: only such a row is over with its round — one running or queued is not. */
const ENDED: ReadonlySet<string> = new Set(['done', 'failed', 'paused']);
