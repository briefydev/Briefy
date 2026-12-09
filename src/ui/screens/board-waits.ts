// What waits on you on the board, and what does not: the rows `board-model.ts` keeps out of needs you.
import { taskWord } from '../../core/words.js';
import { ASKED_AGAIN, LEFT_BEHIND } from '../../memory/short-jobs.js';
import type { TaskNode } from '../tree.js';

/** **Nothing of it waits on you** (the owner, 2026-10-29: the board said "Needs you 629"): finished work that commits
 *  nothing — an investigation, as a review already was (a `run` may commit: e66's did) — or a goal's, which lands with its goal; and a job Briefy asked
 *  again itself after a restart (`short-jobs.ts LEFT_BEHIND`), which is no failure of yours. 123 investigations, 182
 *  goal tasks and 50 such jobs stood under needs you that day. */
export const landsElsewhere = (t: TaskNode): boolean => t.mode === 'investigate' || t.mode === 'review' || t.goal !== '';
/** **Its review is out** (`stage` `review`, from `review.priced` until the verdict, or the board's own word): what the
 *  review finds is not in yet, so nothing says it is ready to merge — the offer (`offer.ts`) and the card alike. */
export const reviewOut = (t: Pick<TaskNode, 'stage'>): boolean => t.stage === 'review';
export const nothingOfYours = (t: TaskNode): boolean => taskWord(t) === 'stopped' || taskWord(t) === 'closed' || t.summary === LEFT_BEHIND || t.summary === ASKED_AGAIN;

/** How far a fix is followed back to the work it is about: a fix of a fix of a review of it, and no further. */
const HOPS = 5;
/** The work a row is a fix or a review of, at the top of its links — or nothing, where it has none or one is not held. */
const workOf = (t: TaskNode, tasks: Readonly<Record<string, TaskNode>>): TaskNode | undefined => {
  let at = t;
  for (let hop = 0; hop < HOPS && at.reviewOf !== null; hop += 1) {
    const up = tasks[at.reviewOf];
    if (up === undefined) return undefined;
    at = up;
  }
  return at === t || at.reviewOf !== null ? undefined : at;
};

/** **A fix follows the work it fixes** (the owner, 2026-11-26: the board said "Needs you 187"). A fix has a branch and
 *  a row of its own, and nothing took the row off the board when the work it fixed merged: read off the owner's store
 *  that day, 60 fixes — 51 finished, 5 failed, 4 paused — stood under needs you whose work had landed days before,
 *  every one filed before that merge. Such a row has nothing left to merge, resume or mend: the merge that was its to
 *  wait for has been made. A fix filed **after** the merge is new work on landed code and waits like any other; so
 *  does one whose work has not landed, or whose work this client does not hold. Read off the rows' own times, never
 *  the clock. */
export const landedWithItsWork = (t: TaskNode, tasks: Readonly<Record<string, TaskNode>>): boolean => {
  const work = t.reviewOf === null || !ENDED.has(t.state) ? undefined : workOf(t, tasks);
  return work?.state === 'merged' && work.mergedAt !== undefined && t.startedAt <= work.mergedAt;
};
/** The states a row's own clock has stopped in: only such a row can be over with its work — one running or queued is not. */
const ENDED: ReadonlySet<string> = new Set(['done', 'failed', 'paused']);
