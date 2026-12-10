// The existing review loop's decision point; feedback delivery remains the runner's responsibility.
import type { EventBus, Stamped } from '../core/events.js';
import { err, ok, toError, type Result } from '../core/result.js';
import { taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import type { StartTask, TaskControls } from '../tools/types.js';
import { WITHDRAWN, type Asker } from './ask.js';
import { findingsOf, runningReview } from './findings.js';
import { fixedIn } from './fix-line.js';
import { workNamed } from './review-name.js';
import { blockingIn } from './severity.js';
import { tokensBilled } from './spend.js';
import { currentReview } from './review-state.js';
import { reviewActions } from './review-actions.js';
import { failedReviewAttempt, startedReviewAttempt, reviewAttemptFailure, reviewSubject, reviewHistory as roundsOf, type Decision, type Round, type Snapshot, type History } from './review-history.js';
import { feedbackOwed, REVIEW_FEEDBACK } from './kept-session.js';
import { chainOf, grantedTo, noProgress, overSpent, repairLine, spentUnchanged, UNCHANGED, UNCHANGED_LINE, type Standing } from './review-progress.js';

const NEXT_AFTER_VERDICT = 2;
export const REVIEW_MOVES = ['one more round', 'accept with open findings filed as follow-up tasks', 'split the task'] as const;
type Options = {
  readonly store: Store; readonly bus: EventBus; readonly repo: string; readonly asker?: Asker;
  readonly start: StartTask; readonly plan?: TaskControls['plan']; readonly settled?: (taskId: string) => void;
  readonly more: (row: TaskRow) => Promise<Result<string, string>>;
  /** Verdicts a task gets before its must-fixes wait for the owner, by the dial as it now stands (`effort.ts reviewRounds`). */
  readonly rounds: () => number;
  /** Nobody is asked (full-auto): the rounds spent, what stands is the take's note (`disposition.ts retryOver`). */ readonly unattended?: (() => boolean) | undefined;
};
type ReviewDecision = {
  readonly allowed: (row: TaskRow, round: number) => boolean;
  /** `found`: the verdict being filed now, not yet in the history. */
  readonly continues: (row: TaskRow, found?: Standing) => boolean;
  readonly additional: (row: TaskRow) => boolean;
  /** The granted round whose work is task `id` ended with nothing changed: it is spent with nothing read, and the card
   *  is back. False where no granted round waits on that task, so nothing was done. */
  readonly unchanged: (row: TaskRow, id: string) => boolean;
  readonly concluded: (row: TaskRow, id: string) => boolean;
  readonly last: (row: TaskRow, previous?: boolean) => boolean;
  readonly hold: (row: TaskRow) => boolean;
  readonly recover: () => void; readonly stop: () => void;
};

const waitingDecision = (row: TaskRow, round: number): Snapshot => ({
  type: 'task.review-decision', taskId: row.id, round, tip: row.review?.upTo ?? '', allow: round, deadline: 0,
  timedOut: false, choice: 'waiting', applied: false, result: '', questionId: `review-decision-${row.id}-${String(round)}`,
});
const finishedDecision = (d: Decision | undefined): boolean => d !== undefined && d.applied && d.choice !== 'more';
const needsCard = (d: Decision | undefined): boolean => d === undefined || d.choice === 'more' || finishedDecision(d);
const pendingTimeout = (d: Decision, rounds: number): boolean => d.timedOut && rounds < d.allow;
const roundLimit = (d: Decision | undefined, rounds: number): number => d === undefined ? rounds : finishedDecision(d) ? Math.max(d.allow, d.round + rounds) : d.allow;
/** The newest verdict was filed owing the owner a decision, and none is on record yet. Read from what that verdict
 *  itself wrote (`reviewDecisionNotice`), never judged again from the event's findings: those are clipped, cut to
 *  the shown few and carry no owner overruling, so a second judgment could disagree with the one that filed no fix. */
const stalled = (h: History): boolean => h.decision === undefined && h.rounds.at(-1)?.decisionRequired === true;
/** **A verdict that owed no decision holds no read back** (2026-12-03, as one fix round became the default). At the
 *  rounds a task gets unasked, a verdict with a must-fix owes the owner's decision and says so on its event. One that
 *  does not was no reading of the repair: a re-check that could not be made, or a verdict that sent for a fix under a
 *  higher dial, since lowered. The fix it leaves is read once — at exactly those rounds, so a read that fails again asks. */
const unreadAt = (h: History, rounds: number): boolean => h.decision === undefined && h.rounds.length === rounds && h.rounds.at(-1)?.decisionRequired !== true;
const pendingMore = (d: Decision | undefined, rounds: number): boolean => d?.choice === 'more' && (d.applied || d.result !== '') && rounds < d.allow;
const retired = (row: TaskRow): boolean => ['merged', 'failed', 'dropped'].includes(row.state);
const standing = (store: Store, row: TaskRow): boolean => row.review?.state !== 'reviewed' || blockingIn(findingsOf(store, row.id)).length > 0;

/** Persist the obligation with its verdict, so a crash before showing the card loses no new decision. */
export const reviewDecisionNotice = (at: { readonly waiting: boolean; readonly blocking: number; readonly settled: 'no' | undefined }): { readonly decisionRequired?: true } =>
  at.waiting && at.blocking > 0 && at.settled !== 'no' ? { decisionRequired: true } : {};

export const createReviewDecision = (o: Options): ReviewDecision => {
  const open = new Map<string, string>();
  const owners = new Map<string, string>();
  const applying = new Set<string>();
  const queued = new Set<string>();
  const actions = reviewActions(o);
  let stopped = false;
  const alive = (): boolean => !stopped;
  const rootOf = (row: TaskRow): TaskRow => {
    const root = fixedIn(o.store, row) ?? row;
    return taskIn(o.store, root.id) ?? root;
  };
  const keep = (d: Snapshot): void => { o.bus.emit(d); };
  const say = (id: string, detail: string): void => {
    o.store.updateTask(id, { lastAction: detail });
    o.bus.emit({ type: 'task.alert', taskId: id, kind: 'no-take', detail });
  };
  const trace = (row: TaskRow): Result<History, string> => {
    const read = roundsOf(o.store, rootOf(row).id);
    if (!read.ok) return read;
    const d = read.value.decision;
    if (d?.choice !== 'waiting' || !d.timedOut || d.allow <= read.value.rounds.length) return read;
    const started = d.result === '' ? ok(false) : startedReviewAttempt(o.store, d, read.value);
    if (!started.ok) return started;
    return started.value ? read : ok({ ...read.value, decision: { ...d, allow: read.value.rounds.length, result: '' } });
  };
  const subject = (row: TaskRow): TaskRow => { const read = trace(row); return read.ok ? reviewSubject(o.store, row, read.value) : row; };
  const waiting = (row: TaskRow, history: History): Snapshot => ({ ...waitingDecision(row, history.rounds.length), tip: subject(row).review?.upTo ?? '' });
  const close = (row: TaskRow, history: History): void => {
    open.delete(row.id);
    const d = history.decision;
    if (d !== undefined) { owners.delete(d.questionId); o.asker?.answer(d.questionId, WITHDRAWN); }
    if (!retired(row) && (d === undefined || !finishedDecision(d) || (history.rounds.at(-1)?.seq ?? 0) > d.seq)) keep({ ...waitingDecision(row, history.rounds.length), ...d, choice: 'converged', applied: true, round: history.rounds.length, allow: history.rounds.length + o.rounds() });
  };
  const allowed = (row: TaskRow, round: number): boolean => {
    const read = trace(row);
    return read.ok && round <= (stalled(read.value) ? read.value.rounds.length : roundLimit(read.value.decision, o.rounds()));
  };
  const continues = (row: TaskRow, found?: Standing): boolean => {
    const read = trace(row);
    if (!read.ok || !allowed(row, read.value.rounds.length + NEXT_AFTER_VERDICT)) return false;
    return found === undefined || read.value.decision !== undefined || (noProgress(rootOf(row), read.value, { before: read.value.rounds.at(-1), found }) === undefined && overSpent(o.store, rootOf(row), read.value).length === 0);
  };
  const cardText = (row: TaskRow, history: History): string => {
    const { rounds } = history;
    const ids = chainOf(o.store, row);
    return [
      `Review needs your decision for ${workNamed(row.id, row.brief)}.`,
      `Must-fixes per round: ${rounds.map((r, i) => `${String(i + 1)}: ${String(r.blocking)}`).join(' · ')}`,
      ...repairLine(row, history, o.rounds()),
      ...overSpent(o.store, rootOf(row), history),
      `Affected files: ${[...new Set(rounds.flatMap((r) => r.findings.map((f) => f.path)))].join(', ')}`,
      `Tokens so far: ${String(tokensBilled(o.store, ids))}`,
      `Reviewed work: ${workNamed(subject(row).id, subject(row).brief)} at ${subject(row).review?.upTo ?? ''}`,
      `Open findings:\n${JSON.stringify(blockingIn(findingsOf(o.store, subject(row).id)))}`,
      'No further round runs until you choose one; this card stays available.',
    ].join('\n');
  };
  const reset = (row: TaskRow, d: Decision, why: string): void => {
    say(row.id, `Review decision could not finish: ${why}`);
    keep({ ...d, choice: 'waiting', applied: false });
    show(row);
  };
  const finish = (row: TaskRow, d: Decision, result: string): void => {
    const history = trace(row);
    const saved = d.choice === 'accept' ? actions.accept(subject(row), result, history.ok ? history.value.rounds.at(-1) : undefined) : ok(undefined);
    if (!saved.ok) { reset(row, d, saved.error); return; }
    keep({ ...d, applied: true, result, allow: d.round + o.rounds() });
    say(row.id, d.choice === 'accept' ? `Open review findings accepted by the owner; follow-up tasks ${result}` : `Remaining work sent for planning: ${result}`);
    o.settled?.(row.id);
  };
  const more = async (row: TaskRow, d: Decision): Promise<void> => {
    const read = trace(row);
    // A late answer cannot buy a duplicate of the fourth round already bought by this card's timeout.
    if (read.ok && pendingTimeout(d, read.value.rounds.length) && d.result !== '') { keep({ ...d, applied: true }); return; }
    keep({ ...d, result: row.id });
    const sent = await o.more(subject(row));
    if (!currentAttempt(row, d)) return;
    if (!sent.ok) {
      reset(row, { ...d, allow: read.ok ? read.value.rounds.length : d.round, timedOut: true, result: '' }, sent.error);
      return;
    }
    keep({ ...d, applied: d.choice === 'more', result: sent.value });
  };
  const currentAttempt = (row: TaskRow, d: Decision): boolean => {
    const read = trace(row);
    return alive() && matches(row, d) && read.ok && read.value.decision?.allow === d.allow && read.value.decision.choice === d.choice;
  };
  const matches = (row: TaskRow, d: Decision): boolean => {
    const read = trace(row);
    return read.ok && read.value.rounds.length === d.round && subject(row).review?.upTo === d.tip;
  };
  const ready = (row: TaskRow, d: Decision): Promise<Result<void, string>> => {
    if (!matches(row, d)) return Promise.resolve(err('the findings changed after the card was shown'));
    if (d.timedOut && d.result !== '' && d.round < d.allow) return Promise.resolve(err('the feedback round is still running or awaiting review; answer after its verdict'));
    if (row.state !== 'done' || runningReview(taskRows(o.store), row.id) !== undefined) return Promise.resolve(err('the work is still running or being reviewed'));
    return d.choice === 'split' ? Promise.resolve(ok(undefined)) : currentReview(o.repo, subject(row), d.tip);
  };
  const settle = (d: Decision): void => {
    const row = taskIn(o.store, d.taskId);
    if (row === undefined) return;
    if (!matches(row, d)) { reset(row, d, 'the findings changed while the decision was checked'); return; }
    const result = d.choice === 'accept' ? actions.followups(subject(row)) : actions.split(subject(row));
    if (!result.ok) { reset(row, d, result.error); return; }
    finish(row, d, result.value);
  };
  const perform = async (d: Decision): Promise<void> => {
    const row = taskIn(o.store, d.taskId);
    if (row === undefined || !alive() || d.applied) return;
    if (d.choice === 'more') { await more(row, d); return; }
    if (d.choice === 'waiting') return;
    const current = await ready(row, d);
    if (!alive()) return;
    if (!current.ok) { reset(row, d, current.error); return; }
    settle(d);
  };
  const apply = (d: Decision): void => {
    if (applying.has(d.taskId)) { queued.add(d.taskId); return; }
    applying.add(d.taskId);
    void perform(d).catch((error: unknown) => {
      const row = taskIn(o.store, d.taskId);
      if (alive() && row !== undefined) reset(row, { ...d, allow: d.round, timedOut: true, result: '' }, toError(error).message);
    }).finally(() => {
      applying.delete(d.taskId);
      if (!queued.delete(d.taskId) || !alive()) return;
      const read = roundsOf(o.store, d.taskId);
      if (read.ok && read.value.decision !== undefined) apply(read.value.decision);
    });
  };
  const raise = (row: TaskRow, d: Decision, history: History): void => {
    if (o.unattended?.() === true) return;
    if (o.asker === undefined) { say(row.id, 'Review needs an owner decision; the question card is unavailable.'); return; }
    const text = cardText(row, history);
    owners.set(d.questionId, row.id);
    if (open.get(row.id) !== text) {
      open.set(row.id, text);
      void o.asker.ask(text, REVIEW_MOVES, { id: d.questionId, taskId: row.id, kind: 'question', kept: true });
    }
  };
  const prepare = (row: TaskRow, history: History): Decision | undefined => {
    if (pendingMore(history.decision, history.rounds.length)) return undefined;
    if (needsCard(history.decision)) keep(waiting(row, history));
    else if (history.decision?.choice === 'waiting') keep({ ...history.decision, round: history.rounds.length, tip: subject(row).review?.upTo ?? '', ...(spentUnchanged(history.decision) && history.decision.round !== history.rounds.length ? { result: '' } : {}) });
    const latest = trace(row);
    return latest.ok ? latest.value.decision : undefined;
  };
  const releaseFailed = (row: TaskRow, history: History): boolean => {
    const d = history.decision;
    if (d === undefined || history.rounds.length >= d.allow) return false;
    const failed = failedReviewAttempt(o.store, d);
    if (failed === undefined) return false;
    reset(row, { ...d, timedOut: true, allow: history.rounds.length, result: '' }, failed);
    return true;
  };
  /** The history, or one line on the task that says it could not be read. */
  const traceSaid = (row: TaskRow): Result<History, string> => {
    const read = trace(row);
    if (!read.ok) say(row.id, `Review history could not be read: ${read.error}`);
    return read;
  };
  const show = (row: TaskRow): void => {
    if (!alive()) return;
    const read = traceSaid(row);
    if (!read.ok) return;
    if (retired(row) || !standing(o.store, subject(row))) { close(row, read.value); return; }
    if (releaseFailed(row, read.value)) return;
    if (finishedDecision(read.value.decision) && read.value.rounds.length < roundLimit(read.value.decision, o.rounds())) return;
    const d = prepare(row, read.value);
    if (d === undefined) return;
    if (d.choice === 'waiting') raise(row, d, read.value);
    else apply(d);
  };
  const unchanged = (row: TaskRow, id: string): boolean => {
    const read = trace(row);
    if (!alive() || !read.ok || grantedTo(read.value) !== id || runningReview(taskRows(o.store), row.id) !== undefined) return false;
    const d = read.value.decision;
    if (d === undefined) return false;
    say(row.id, UNCHANGED_LINE);
    keep({ ...d, choice: 'waiting', applied: false, timedOut: false, allow: read.value.rounds.length, result: UNCHANGED });
    show(row);
    return true;
  };
  const answer = (row: TaskRow, d: Decision, text: string): void => {
    const choice = REVIEW_MOVES.findIndex((move) => move === text);
    if (choice < 0) { queueMicrotask(() => { show(row); }); return; }
    const read = trace(row);
    if (!read.ok) return;
    keep({ ...d, ...(spentUnchanged(d) ? { result: '' } : {}), choice: choice === 0 ? 'more' : choice === 1 ? 'accept' : 'split', allow: choice === 0 ? read.value.rounds.length + 1 : d.allow, timedOut: choice === 0 ? pendingTimeout(d, read.value.rounds.length) : d.timedOut, applied: false });
    const saved = trace(row);
    if (saved.ok && saved.value.decision !== undefined) apply(saved.value.decision);
  };
  const onReviewed = (e: Round): void => {
    if (e.amended === true || e.blocking !== 0) return;
    const row = taskIn(o.store, e.taskId);
    if (row !== undefined) show(rootOf(row));
  };
  const recoverFailure = (e: Stamped): boolean => {
    if (reviewAttemptFailure(e) === undefined || !('taskId' in e) || e.taskId === undefined) return false;
    const row = taskIn(o.store, e.taskId);
    if (row === undefined) return true;
    if (e.type === 'task.failed' && row.reviewOf === null) {
      // Ordinary failures have no review obligation. Check only this task's durable facts before
      // loading its chain; read errors retain recovery rather than hiding a pending decision.
      const history = o.store.events(row.id, 1, ['task.reviewed', 'task.review-decision']);
      if (history.ok && history.value.length === 0) return true;
    }
    queueMicrotask(() => { recoverRow(rootOf(row)); });
    return true;
  };
  const unsubscribe = o.bus.subscribe((e) => {
    if (e.type === 'task.reviewed') { onReviewed(e); return; }
    if (recoverFailure(e)) return;
    if (e.type !== 'question.answered') return;
    const id = owners.get(e.questionId);
    if (id === undefined) return;
    const row = taskIn(o.store, id);
    if (row === undefined) return;
    open.delete(id);
    const read = trace(row);
    if (!read.ok || read.value.decision?.choice !== 'waiting') return;
    if (e.by === 'owner') answer(row, read.value.decision, e.answer);
    else queueMicrotask(() => { show(row); });
  });
  const recoverRow = (row: TaskRow): void => {
    if (retired(row)) return;
    const read = traceSaid(row);
    if (!read.ok) return;
    // Feedback nobody took up, and no round left to take it in — a dial lowered since its verdict, or this default met
    // by a task begun under three rounds: the owner's to decide, never a task that waits unsaid (the second read, 2026-12-03).
    const unsent = feedbackOwed(row) && !allowed(row, read.value.rounds.length + 1);
    if (read.value.decision !== undefined || unsent || row.state === 'done' && read.value.rounds.at(-1)?.decisionRequired === true) show(row);
  };
  /** A verdict's findings sent to a session the last daemon never took up (decision 22): the same path again, once —
   *  into that session where it still reopens, else one fix task — never both. */
  const owed = (row: TaskRow): void => {
    if (!feedbackOwed(row)) return;
    const read = trace(row);
    if (!read.ok || read.value.decision?.choice === 'waiting' || !allowed(row, read.value.rounds.length + 1)) return;
    void o.more(row).catch((e: unknown) => { if (alive()) say(row.id, `${REVIEW_FEEDBACK} could not be taken up after a restart: ${toError(e).message}`); });
  };
  return {
    allowed, continues,
    unchanged,
    additional: (row) => { const read = trace(row); return read.ok && !finishedDecision(read.value.decision) && read.value.rounds.length >= o.rounds() && allowed(row, read.value.rounds.length + 1); },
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
