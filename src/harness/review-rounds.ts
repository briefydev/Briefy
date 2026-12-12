// The review loop's decision point: one fix round, then what stands is a note and the work goes on (owner, 2026-12-05:
// only money, publishing, deleting, secrets and the project's own red check hold work). Feedback delivery remains the
// runner's responsibility.
import type { EventBus, Stamped } from '../core/events.js';
import { toError, type Result } from '../core/result.js';
import { taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import { WITHDRAWN, type Asker } from './ask.js';
import { findingsOf } from './findings.js';
import { fixedIn } from './fix-line.js';
import { blockingIn, mustFixLine, reviewFact } from './severity.js';
import { reviewAttemptFailure, reviewSubject, reviewHistory as roundsOf, type Decision, type Round, type Snapshot, type History } from './review-history.js';
import { feedbackOwed, REVIEW_FEEDBACK } from './kept-session.js';
import { noProgress, overSpent, repairLine, type Standing } from './review-progress.js';

const NEXT_AFTER_VERDICT = 2;
/** Why no review round follows: its one fix round is spent, and what stood is its note (`note`). */
export const ROUNDS_SPENT = 'No further review round runs: its rounds are spent.';
/** What a must-fix kept as a note says it was superseded by. */
const NOTED = 'Kept as a note: no further fix round runs';
type Options = {
  readonly store: Store; readonly bus: EventBus; readonly asker?: Asker; readonly settled?: (taskId: string) => void;
  readonly more: (row: TaskRow) => Promise<Result<string, string>>;
  /** Verdicts a task gets before what stands is a note (`budgets.ts REVIEW.verdicts`). */
  readonly rounds: () => number;
};
type ReviewDecision = {
  readonly allowed: (row: TaskRow, round: number) => boolean;
  /** `found`: the verdict being filed now, not yet in the history. */
  readonly continues: (row: TaskRow, found?: Standing) => boolean;
  readonly concluded: (row: TaskRow, id: string) => boolean;
  readonly last: (row: TaskRow, previous?: boolean) => boolean;
  /** No further round is allowed: what stands is kept as a note now. False once it is, so nothing waits on it. */
  readonly hold: (row: TaskRow) => boolean;
  readonly recover: () => void; readonly stop: () => void;
};

const decisionAt = (row: TaskRow, round: number): Snapshot => ({
  type: 'task.review-decision', taskId: row.id, round, tip: row.review?.upTo ?? '', allow: round, deadline: 0,
  timedOut: false, choice: 'waiting', applied: false, result: '', questionId: `review-decision-${row.id}-${String(round)}`,
});
/** A decision that settled the round: a note kept, a review that converged, or an owner's answer to an earlier version's
 *  card. One an earlier version left open, or a round its card granted, settles nothing and grants nothing. */
const settled = (d: Decision): boolean => d.applied && d.choice !== 'more' && d.choice !== 'waiting';
/** The rounds a chain may have: the verdicts it gets, or the verdict that owed a decision where none is on record — read
 *  from what that verdict itself wrote (`reviewDecisionNotice`), never judged again from the event's clipped findings.
 *  After a settled decision, as many again for work that changes after it. */
const limitOf = (h: History, rounds: number): number => {
  const d = h.decision;
  if (d !== undefined && settled(d)) return Math.max(d.allow, d.round + rounds);
  return h.rounds.at(-1)?.decisionRequired === true ? h.rounds.length : rounds;
};
/** **A verdict that owed no decision holds no read back** (2026-12-03, as one fix round became the default). At the
 *  rounds a task gets, a verdict with a must-fix owes its note and says so on its event. One that does not was no
 *  reading of the repair: a re-check that could not be made. The fix it leaves is read once — at exactly those rounds,
 *  so a read that fails again is a note. */
const unreadAt = (h: History, rounds: number): boolean => h.decision === undefined && h.rounds.length === rounds && h.rounds.at(-1)?.decisionRequired !== true;
const retired = (row: TaskRow): boolean => ['merged', 'failed', 'dropped'].includes(row.state);
const standing = (store: Store, row: TaskRow): boolean => row.review?.state !== 'reviewed' || blockingIn(findingsOf(store, row.id)).length > 0;

/** Persist the obligation with its verdict, so a crash before the note is kept loses no new decision. */
export const reviewDecisionNotice = (at: { readonly waiting: boolean; readonly blocking: number; readonly settled: 'no' | undefined }): { readonly decisionRequired?: true } =>
  at.waiting && at.blocking > 0 && at.settled !== 'no' ? { decisionRequired: true } : {};

export const createReviewDecision = (o: Options): ReviewDecision => {
  let stopped = false;
  const rootOf = (row: TaskRow): TaskRow => {
    const root = fixedIn(o.store, row) ?? row;
    return taskIn(o.store, root.id) ?? root;
  };
  const keep = (d: Snapshot): void => { o.bus.emit(d); };
  const say = (id: string, detail: string): void => {
    o.store.updateTask(id, { lastAction: detail });
    o.bus.emit({ type: 'task.alert', taskId: id, kind: 'no-take', detail });
  };
  const trace = (row: TaskRow): Result<History, string> => roundsOf(o.store, rootOf(row).id);
  /** The history, or one line on the task that says it could not be read. */
  const traceSaid = (row: TaskRow): Result<History, string> => {
    const read = trace(row);
    if (!read.ok) say(row.id, `Review history could not be read: ${read.error}`);
    return read;
  };
  const subject = (row: TaskRow): TaskRow => { const read = trace(row); return read.ok ? reviewSubject(o.store, row, read.value) : row; };
  const allowed = (row: TaskRow, round: number): boolean => {
    const read = trace(row);
    return read.ok && round <= limitOf(read.value, o.rounds());
  };
  const continues = (row: TaskRow, found?: Standing): boolean => {
    const read = trace(row);
    if (!read.ok || !allowed(row, read.value.rounds.length + NEXT_AFTER_VERDICT)) return false;
    return found === undefined || read.value.decision !== undefined && settled(read.value.decision) || (noProgress(rootOf(row), read.value, { before: read.value.rounds.at(-1), found }) === undefined && overSpent(o.store, rootOf(row), read.value).length === 0);
  };
  /** A card an earlier version raised is withdrawn once its round is settled. */
  const withdraw = (d: Decision | undefined): void => { if (d !== undefined && !settled(d)) o.asker?.answer(d.questionId, WITHDRAWN); };
  const close = (row: TaskRow, h: History): void => {
    const d = h.decision;
    withdraw(d);
    if (!retired(row) && (d === undefined || !settled(d) || (h.rounds.at(-1)?.seq ?? 0) > d.seq)) keep({ ...decisionAt(row, h.rounds.length), choice: 'converged', applied: true, allow: h.rounds.length + o.rounds() });
  };
  /** **One fix round, then a note.** Where the rounds are spent, or the repair moved nothing, what the review left
   *  standing is kept on the work as a note — `/review` reads it — and the work goes on as an accepted review does
   *  (`disposition.ts dispositionReview`). Never a card that waits: nobody may be there to answer it, and it held the
   *  work until someone did. */
  /** Sets the work's blocking findings down as a note on its row; why not, where that could not be saved. */
  const setDown = (work: TaskRow): string | null => {
    const kept = findingsOf(o.store, work.id).map((f) => (blockingIn([f]).length === 0 ? f : { ...f, superseded: NOTED }));
    const saved = o.store.updateTask(work.id, { reviewFindings: JSON.stringify(kept), review: reviewFact(kept, { upTo: work.review?.upTo ?? '', confidence: work.review?.confidence ?? null }) });
    return saved.ok ? null : saved.error.message;
  };
  const note = (row: TaskRow, h: History): void => {
    const work = subject(row), findings = blockingIn(findingsOf(o.store, work.id)), previous = h.rounds.at(-1), upTo = work.review?.upTo ?? '';
    const unkept = previous === undefined ? 'the review before it is unavailable' : setDown(work);
    if (unkept !== null || previous === undefined) { say(row.id, `Review findings could not be kept as a note: ${unkept ?? ''}`); return; }
    const noted = [`${mustFixLine(findings.length)} kept as a note: no further fix round runs, and the work goes on — /review ${work.id} reads them.`, ...repairLine(row, h, o.rounds()), ...overSpent(o.store, rootOf(row), h)].join(' ');
    o.bus.emit({ type: 'task.review-accepted', taskId: work.id, reviewTaskId: previous.reviewTaskId, adapter: previous.adapter, upTo, followups: '', noted, findings: [...findings] });
    withdraw(h.decision);
    keep({ ...decisionAt(row, h.rounds.length), tip: upTo, choice: 'accept', applied: true, allow: h.rounds.length + o.rounds() });
    say(row.id, noted);
    o.settled?.(row.id);
  };
  const show = (row: TaskRow): void => {
    if (stopped) return;
    const read = traceSaid(row);
    if (!read.ok) return;
    if (retired(row) || !standing(o.store, subject(row))) { close(row, read.value); return; }
    const d = read.value.decision;
    if (d !== undefined && settled(d) && read.value.rounds.length < limitOf(read.value, o.rounds())) return;
    note(row, read.value);
  };
  const onReviewed = (e: Round): void => {
    if (e.amended === true || e.blocking !== 0) return;
    const row = taskIn(o.store, e.taskId);
    if (row !== undefined) show(rootOf(row));
  };
  const recoverRow = (row: TaskRow): void => {
    if (retired(row)) return;
    const read = traceSaid(row);
    if (!read.ok) return;
    // Feedback nobody took up, and no round left to take it in — a dial lowered since its verdict, or this default met
    // by a task begun under three rounds: a note, never a task that waits unsaid (the second read, 2026-12-03).
    const unsent = feedbackOwed(row) && !allowed(row, read.value.rounds.length + 1);
    if (read.value.decision !== undefined || unsent || row.state === 'done' && read.value.rounds.at(-1)?.decisionRequired === true) show(row);
  };
  const recoverFailure = (e: Stamped): void => {
    if (reviewAttemptFailure(e) === undefined || !('taskId' in e) || e.taskId === undefined) return;
    const row = taskIn(o.store, e.taskId);
    if (row === undefined) return;
    if (e.type === 'task.failed' && row.reviewOf === null) {
      // Ordinary failures have no review obligation. Check only this task's durable facts before
      // loading its chain; read errors retain recovery rather than hiding a pending decision.
      const history = o.store.events(row.id, 1, ['task.reviewed', 'task.review-decision']);
      if (history.ok && history.value.length === 0) return;
    }
    queueMicrotask(() => { recoverRow(rootOf(row)); });
  };
  const unsubscribe = o.bus.subscribe((e) => {
    if (e.type === 'task.reviewed') onReviewed(e);
    else recoverFailure(e);
  });
  /** A verdict's findings sent to a session the last daemon never took up (decision 22): the same path again, once —
   *  into that session where it still reopens, else one fix task — never both. */
  const owed = (row: TaskRow): void => {
    if (!feedbackOwed(row)) return;
    const read = trace(row);
    if (!read.ok || !allowed(row, read.value.rounds.length + 1)) return;
    void o.more(row).catch((e: unknown) => { if (!stopped) say(row.id, `${REVIEW_FEEDBACK} could not be taken up after a restart: ${toError(e).message}`); });
  };
  return {
    allowed, continues,
    concluded: (row, id) => { const read = trace(row); return read.ok && read.value.rounds.some((r) => r.reviewTaskId === id); },
    last: (row, previous) => previous === true || !continues(row),
    hold: (row) => {
      const root = rootOf(row), read = trace(root);
      if (read.ok && (allowed(root, read.value.rounds.length + 1) || unreadAt(read.value, o.rounds()))) return false;
      show(root);
      return !read.ok || !allowed(root, read.value.rounds.length + 1);
    },
    recover: () => { for (const row of taskRows(o.store).filter((r) => r.reviewOf === null && r.mode === 'implement')) { owed(row); recoverRow(row); } },
    stop: () => { stopped = true; unsubscribe(); },
  };
};
