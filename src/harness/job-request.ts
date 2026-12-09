// Filing and replay read the same typed request; mutable rows supply identity only at filing.
import { shortJobSchema, type JobInput, type ShortJobRequest } from '../memory/short-jobs.js';
import type { Store, TaskRow } from '../memory/store.js';
import { err, ok, type Result } from '../core/result.js';
import { FOR_AN_UPDATE } from '../core/words.js';
import { BY_YOU } from '../tools/types.js';
import { pausedBy, pausedOutcome } from './legs.js';
import { LIFECYCLE } from '../core/lifecycle.js';
import { asMode } from '../core/intent.js';

/** The update's own pause, whether its worker checkpointed or its slot wait was restamped during shutdown.
 *  A user's pause has different words; a stopped or finished task stays stopped even with an old update summary. */
export const heldForUpdate = (r: Pick<TaskRow, 'state' | 'summary'>): boolean => (r.state === 'paused' || r.state === 'queued') && r.summary === pausedOutcome(FOR_AN_UPDATE);

/** **A saved short job no worker ever took** (the owner, 2026-10-28 22:24: queued reviews #2707 and #2713 and planners
 *  #2723 and #2728 were cut by a restart before they started): still queued, or held for an update before a worker had
 *  it. A worker's lease is what writes `workerId` (`tasks.ts`), and nothing clears it. A restart keeps such a job's row,
 *  id and queue place; only a job that started is ended and asked again (`review-session.ts endLeftShortJobs`).
 *  The stored request is read last: on a board snapshot it is a whole-row read (`task-state.ts keep`). */
export const untaken = (r: TaskRow): boolean => r.workerId === null && (r.state === 'queued' || heldForUpdate(r)) && r.shortRequest !== undefined;

/** **Work a review was asked for before it finished** (`review-early.ts`): a quick review asked while its checks ran, or
 *  one of finished work that new work has since reopened. Either way it is never a verdict for work still going on: the
 *  task's own next end asks its review. */
export const unfinishedWork = (target: Pick<TaskRow, 'mode' | 'state'> | undefined): boolean => target !== undefined && asMode(target.mode) === 'implement' && LIFECYCLE.task.unfinished.some((state) => state === target.state);

/** The findings job of a task's own quick review: the one whose answer is that task's verdict. */
export const quickReview = (r: TaskRow | undefined): boolean => r?.operation === 'review' && typeof r.targetId === 'string' && r.inputState?.answer === 'findings';
/** **Paused by the owner, it waits for its `/resume` with a reader**: its wait in this daemon goes on
 *  (`review-session.ts inSession`), and the next daemon waits on the same row (`endLeftShortJobs`), never starting it.
 *  Ended at the pause, its resumed answer reached nobody and the task never had its verdict. */
export const ownerPausedReview = (r: TaskRow): boolean => r.state === 'paused' && r.dismissedAt === 0 && pausedBy(r.summary) === BY_YOU && quickReview(r);

/** The short jobs whose run has already returned in this daemon, by store. Its caller has had its answer, so such a row
 *  is never awaited as one no worker took: a run that came back with its row still unclaimed held every later ask for it
 *  forever (goal-check g143; a review whose start failed before its lease, pr-review's retried look). A new daemon starts
 *  with none, so a row its restart kept is still awaited. */
const returned = new WeakMap<Store, Set<string>>();
export const runReturned = (store: Store, id: string): void => { returned.set(store, (returned.get(store) ?? new Set()).add(id)); };
/** A job its restart kept for its caller to await: untaken, and not one whose run returned here. */
export const kept = (store: Store, r: TaskRow): boolean => untaken(r) && returned.get(store)?.has(r.id) !== true;

type ReviewInput = { readonly of?: TaskRow; readonly fix?: TaskRow; readonly from?: string; readonly against?: string; readonly inputState?: JobInput };
type RecheckRequest = { readonly operation: 'recheck'; readonly jobId: string; readonly targetId: string; readonly fixId: string; readonly inputState: JobInput };
type DetachedReview = { readonly operation: 'review'; readonly jobId: string };
export type RecoveryRequest = string | RecheckRequest | DetachedReview;

export const followRequest = (store: Store, original: TaskRow, kind: 'answer' | 'reviewer'): Result<TaskRow, string> => {
  let row = original;
  const seen = new Set<string>();
  while (row.replacementId !== undefined) {
    if (seen.has(row.id)) return err(`the ${kind} replacement chain contains a cycle`);
    seen.add(row.id);
    const next = store.task(row.replacementId);
    if (!next.ok) return err(next.error.message);
    if (next.value === null) return err(`missing ${kind} replacement #${row.replacementId}`);
    row = next.value;
  }
  return ok(row);
};

export const requestIn = (row: TaskRow): ShortJobRequest => row.shortRequest ?? shortJobSchema.parse({
  originalRequest: row.originalRequest, operation: row.operation, targetId: row.targetId,
  fixId: row.fixId, goalId: row.goalId, repo: row.repo, evidence: row.evidence, inputState: row.inputState,
});

const evidenceOf = (brief: string): string => {
  const marker = 'The diff:\n';
  const start = brief.indexOf(marker);
  if (start === -1) return '';
  return brief.slice(start + marker.length).split('\n\nThis is a short reviewer job.')[0]?.split('\n\nThe files it touches, whole:')[0] ?? '';
};

const fixOf = (o: ReviewInput): TaskRow | undefined => o.fix ?? (o.of?.mode === 'implement' && o.of.reviewOf !== null ? o.of : undefined);
const sourceState = (source: TaskRow | undefined): JobInput => ({
  ...(source?.branch === undefined || source.branch === null ? {} : { branch: source.branch }),
  ...(source?.base === undefined || source.base === null ? {} : { base: source.base }),
});
const inputOf = (source: TaskRow | undefined, o: ReviewInput): JobInput => ({
  ...sourceState(source),
  ...(o.from === undefined || o.from === source?.branch ? {} : { from: o.from }),
  ...(o.against === undefined ? {} : { against: o.against }),
  ...o.inputState,
});
const targetOf = (o: ReviewInput, fix: TaskRow | undefined): string | null =>
  o.fix === undefined ? fix?.reviewOf ?? o.of?.id ?? null : o.of?.id ?? null;

export const reviewRequest = (brief: string, o: ReviewInput): ShortJobRequest => {
  const fix = fixOf(o);
  const source = fix ?? o.of;
  return shortJobSchema.parse({
    originalRequest: brief, operation: fix === undefined ? 'review' : 'recheck',
    targetId: targetOf(o, fix), fixId: fix?.id ?? null,
    goalId: o.of?.goalId ?? null, repo: o.of?.repo ?? null, evidence: evidenceOf(brief),
    inputState: inputOf(source, o),
  });
};

/** **A re-check filed before v50 saved its request** (#2600, 2026-10-28 17:41): only its brief names the fix and the task,
 *  as `recheck.ts recheckLineOf` wrote it, and its `base` is the fix commit its reviewer's checkout was cut at. */
export const legacyRecheck = (row: TaskRow): { readonly fixId: string; readonly targetId: string; readonly head: string } | null => {
  const named = row.shortRequest === undefined ? /^Re-check fix #(\d+) of task #(\d+):/mu.exec(row.brief) : null;
  const [, fixId, targetId] = named ?? [];
  return fixId === undefined || targetId === undefined ? null : { fixId, targetId, head: row.base ?? '' };
};

export const recoveryOf = (row: TaskRow): RecoveryRequest | null => {
  if (row.operation === 'recheck' && typeof row.targetId === 'string' && typeof row.fixId === 'string') {
    return { operation: 'recheck', jobId: row.id, targetId: row.targetId, fixId: row.fixId, inputState: row.inputState ?? {} };
  }
  if (row.operation === 'review' && row.targetId === null) return { operation: 'review', jobId: row.id };
  return row.targetId ?? row.reviewOf;
};
