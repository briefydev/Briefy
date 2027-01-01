// **Which planned work `/recheck` runs again**: read by the daemon's `/recheck` (`harness/goal-stack.ts recheckGoal`) and by
// the client's goal picker, so the two never disagree.

type Goal = { readonly id: string; readonly state: string; readonly summary: string };

/** A goal awaiting its judge, as older goals saved it: `/recheck gN` finishes it on its checks now. */
const judgmentRetry = (goalId: string): string => ` — /recheck ${goalId} to judge completion again`;
export const awaitsGoalJudgment = (row: Goal | null | undefined): boolean => row?.state === 'awaiting' && row.summary.endsWith(judgmentRetry(row.id));
/** Whether an awaiting goal starts nothing (`harness/goals.ts step`): one awaiting you, its parks or its ceiling; one
 *  awaiting only its judge goes on. */
export const holdsWork = (row: Goal | null | undefined): boolean => row?.state === 'awaiting' && !awaitsGoalJudgment(row);
/** The goals `/recheck` runs again: failed, or awaiting only the judgment of its checks. */
export const checksAgain = (row: Goal): boolean => row.state === 'failed' || awaitsGoalJudgment(row);
