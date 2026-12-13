import type { Verification } from './verify.js';
import { recordCorrection } from './request-diagnostics.js';
import type { RequestCause } from '../core/events.js';
import type { Mode } from '../core/intent.js';
import { ownerResumeWords, taskStopReason } from './task-stop.js';
// The existing refusal loop keeps its state; durable admission owns its counters and live-run grant.
import { randomUUID } from 'node:crypto';
import { authorizeTaskRetry, taskRetryGrant, taskRetryRun } from '../memory/task-owner.js';
import type { RetryIdentity, RetryState } from '../memory/task-retries.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import type { Next, Refusals } from './recourse.js';
import { err, type Result } from '../core/result.js';
import { KILL } from '../core/budgets.js';
import { ASK_AGAIN, awaitsYourWord, BY_A_RESTART, CANNOT_GO_ON, CLAIM_HELD, CORRECTION_HELD as HOLD, correctionHeld, endedAtChecks, FOR_AN_UPDATE, RETRIES_SPENT, resumeWith, settledAnswer, settledByGoal, STARTUP_UNSETTLED, WITH_GOAL } from '../core/words.js';
import { BY_YOU } from '../tools/types.js';
import { dayHeld } from './park.js';
import { REQUEST_HELD } from './request-room.js';
import { startupFailed, startupCorrectionLimit } from './silence.js';
import { pausedOutcome, type Progress } from './legs.js';

export type DurableRefusals = { identity: RetryIdentity; state: RetryState };
type Context = { readonly store: Store; readonly diagnosticCause?: RequestCause };
const COUNTERS = ['known', 'retries', 'refused', 'startup', 'startupRetried', 'disputed', 'rewritten', 'reportRetried', 'status', 'grant'] as const;
const heldError = (why: string): Error => new Error(pausedOutcome(why));
/** **Briefy's own bookkeeping, tried once more** (owner, 2026-12-05: one retry with the reason, never a hold on a first
 *  error). A store call on the counters that fails — a locked store — is made again; only a second failure pauses the
 *  task, with the store's own error. The counters stay durable: no correction runs past them on a failed save. */
const twice = <T>(call: () => Result<T, Error>): Result<T, Error> => { const first = call(); return first.ok ? first : call(); };
const requiredRetries = (store: Store, taskId: string): DurableRefusals => {
  const read = twice(() => store.taskRetries(taskId));
  if (!read.ok) throw heldError(read.error.message);
  return read.value;
};
export const loadedRefusals = (o: Context, taskId: string): Refusals => {
  const saved = requiredRetries(o.store, taskId);
  return { ...saved.state, durable: saved };
};
const refreshed = (o: Context, p: Pick<Progress, 'taskId' | 'request' | 'stopRevision'>, durable: DurableRefusals): DurableRefusals => {
  if (p.stopRevision !== undefined && p.stopRevision !== durable.identity.stopRevision) throw heldError('task correction stop authority changed');
  const live = twice(() => o.store.taskRetries(p.taskId));
  if (!live.ok) throw heldError(live.error.message);
  const same = live.value.state.activeRun === taskRetryRun(o.store, p.taskId) && COUNTERS.every((key) => live.value.state[key] === durable.state[key]);
  return { identity: { ...durable.identity, request: p.request ?? live.value.identity.request }, state: same ? live.value.state : durable.state };
};
export const keepRefusals = (o: Context, p: Pick<Progress, 'taskId' | 'request' | 'stopRevision'>, l: Refusals, patch: Partial<RetryState>): void => {
  if (l.durable === undefined) { Object.assign(l, patch); return; }
  const current = refreshed(o, p, l.durable);
  const saved = twice(() => o.store.keepTaskRetries(current.identity, current.state.revision, { ...current.state, ...patch }));
  if (!saved.ok) throw heldError(saved.error.message);
  l.durable = { identity: current.identity, state: saved.value };
  Object.assign(l, saved.value);
  if (patch.status === 'issued') authorizeTaskRetry(o.store, p.taskId, saved.value.grant);
};
/** `patch.sent`: the words the correction is sent in, kept with its charge for a run that takes it over; none given, none kept. */
export const grantRefusal = (o: Context, p: Pick<Progress, 'taskId' | 'request' | 'stopRevision'>, l: Refusals, patch: Partial<RetryState>): void => {
  if ((patch.retries ?? l.retries) > KILL.verifyRetries) throw heldError(`held: ${RETRIES_SPENT}`);
  keepRefusals(o, p, l, { sent: undefined, ...patch, status: 'issued', grant: randomUUID() });
  if (l.durable !== undefined) recordCorrection(o.store, { taskId: p.taskId, taskAt: l.durable.identity.taskAt, state: l.durable.state, cause: o.diagnosticCause ?? 'unknown' });
};
export const retryDispatchHold = (store: Store, taskId: string): string => {
  const read = store.taskRetries(taskId);
  if (!read.ok) return `correction limits cannot be read: ${read.error.message}`;
  const { state } = read.value;
  if (state.activeRun !== '' && state.activeRun !== taskRetryRun(store, taskId)) return HOLD;
  if (state.status === 'clear') return '';
  return state.status === 'issued' && state.grant !== '' && state.grant === taskRetryGrant(store, taskId) ? '' : HOLD;
};
export const clearRefusal = (o: Context, p: Pick<Progress, 'taskId' | 'request' | 'stopRevision'>, l: Refusals): void => {
  if (l.durable !== undefined) {
    const current = requiredRetries(o.store, p.taskId);
    if (p.request !== undefined && p.request !== current.identity.request) return;
  }
  keepRefusals(o, p, l, { status: 'clear', grant: '', sent: undefined });
};

/** A start on the task's own words owes its worker no others; one made in a correction still owes that correction's. */
const startupOwes = (before: RetryState | undefined): string | undefined => (before?.status === 'clear' ? '' : before?.sent);
export const startupCorrection = (o: Context, taskId: string, error: string): boolean => {
  if (!startupFailed(error)) return true;
  const l = loadedRefusals(o, taskId), p = { taskId }, sent = startupOwes(l.durable?.state);
  keepRefusals(o, p, l, { status: 'failed', grant: '' });
  if ((l.durable?.state.startup ?? 0) >= startupCorrectionLimit) return false;
  grantRefusal(o, p, l, { startup: (l.durable?.state.startup ?? 0) + 1, sent });
  return true;
};

export const refusalDecision = (o: Context, p: Pick<Progress, 'taskId' | 'request' | 'stopRevision'>, l: Refusals, next: Next): Next => {
  if (l.durable !== undefined && l.durable.state.status !== 'failed') keepRefusals(o, p, l, { status: 'failed', grant: '' });
  if ('retry' in next) grantRefusal(o, p, l, { retries: l.retries + 1, sent: next.retry });
  else if (next.outcome.ok) clearRefusal(o, p, l);
  return next;
};
/** How many of a task's starts and endings are read back to its last worker start; a longer tail proves nothing. */
const ENDS_READ = 50;
const ENDS = ['task.started', 'task.paused', 'task.failed', 'task.done'] as const;
/** A pause that says how the run before it ended: an update's, a restart's, yours (its goal's too) or an allowance's. */
const orderly = (why: string): boolean =>
  why === FOR_AN_UPDATE || why === BY_YOU || why.startsWith(BY_A_RESTART) || why.startsWith(`${WITH_GOAL} `)
  || why.startsWith(`— ${REQUEST_HELD}`) || dayHeld({ state: 'paused', summary: `paused ${why}` });
/** A run after an orderly end may take up the attempt that ended there: an original one, or a correction already charged
 *  whose words are on record, so its worker can be told them (`owedCorrection`).
 *  Every counter stays as spent, a refused report with no correction charged stays held, and so does a native owner. */
const recoveryState = (o: Context, taskId: string) => {
  const read = o.store.taskRetries(taskId), row = o.store.task(taskId), ends = o.store.events(taskId, ENDS_READ, ENDS);
  if (!read.ok || !row.ok || row.value === null || !ends.ok) return null;
  return { ...read.value, row: row.value, ends: ends.value };
};
/** The row a resume read is the task as it stands: created at the same moment, with the same brief. */
const sameTask = (recovery: TaskRow, identity: RetryIdentity, row: TaskRow): boolean =>
  recovery.at === identity.taskAt && recovery.brief === row.brief && recovery.taskHash === row.taskHash;
const recoveryMatches = (recovery: TaskRow, identity: RetryIdentity, row: TaskRow): boolean => recovery.state === 'paused' && sameTask(recovery, identity, row);
const attemptHeld = (state: RetryState, row: TaskRow): boolean =>
  state.known && (row.ownerToken ?? '') === '' && (state.status === 'issued' ? state.grant !== '' && state.sent !== undefined : state.status === 'clear' && state.grant === '');
type Found = NonNullable<ReturnType<typeof recoveryState>>;
/** Since its last worker started: an orderly pause first, then nothing but pauses, each of a resume no worker started for. */
const orderlyTail = (ends: Found['ends']): boolean => {
  const since = ends.slice(ends.findLastIndex((e) => e.type === 'task.started') + 1), first = since[0];
  return since.length < ENDS_READ && first?.type === 'task.paused' && orderly(first.why) && since.every((e) => e.type === 'task.paused');
};
/** …or, of a correction a word settled (`answerHeld`), the ending it settled and then only pauses: no worker started
 *  since, so none was told it, and the run after them is (`owedCorrection`). A crash's ending is no such word. */
const settledTail = (state: RetryState, ends: Found['ends']): boolean => {
  const since = ends.slice(ends.findLastIndex((e) => e.type === 'task.started') + 1), [first, ...rest] = since;
  return state.status === 'issued' && since.length < ENDS_READ && first?.type === 'task.failed' && awaitsYourWord(first.message) && rest.every((e) => e.type === 'task.paused');
};
const endedOrderly = (state: RetryState, ends: Found['ends']): boolean => {
  const last = ends.at(-1);
  return orderlyTail(ends) || settledTail(state, ends) || (state.status === 'clear' && last?.type === 'task.paused' && last.why.startsWith(BY_A_RESTART));
};
/** Whether a run admitted on this row takes up the attempt an earlier run holds (`recoverRetryAttempt`): the door asks it
 *  of the row as it stands, the admission of the row its resume read. */
const takesOver = ({ identity, state, row, ends }: Found, recovery: TaskRow): boolean =>
  recoveryMatches(recovery, identity, row) && attemptHeld(state, row) && endedOrderly(state, ends) && state.activeRun !== '';
export const recoverRetryAttempt = (o: Context, taskId: string, recovery: TaskRow): void => {
  const found = recoveryState(o, taskId), run = taskRetryRun(o.store, taskId);
  if (found === null || !takesOver(found, recovery) || run === '' || found.state.activeRun === run) return;
  const saved = twice(() => o.store.keepTaskRetries(found.identity, found.state.revision, { ...found.state, activeRun: run }));
  if (!saved.ok) throw heldError(saved.error.message);
  if (found.state.status === 'issued') authorizeTaskRetry(o.store, taskId, found.state.grant);
};

/** **How the task last ended, read off its record** (the fourth walk: the rows #32 and #36 had ended "verifier: …", and
 *  two held resumes wrote the hold over their summaries): its latest failure or pause, past the pauses that leave the
 *  attempt as it was — a restart's, an update's, an unconfirmed claim's (`reopen.ts claimPause`) and the hold's own. A
 *  start, or an ending since, is not one. The row's summary where its record has none. */
const KEPT_BY = [BY_A_RESTART, FOR_AN_UPDATE, CLAIM_HELD] as const;
const keepsAttempt = (why: string): boolean => correctionHeld(why) || KEPT_BY.some((by) => why.startsWith(by));
const endingOf = ({ ends, row }: Pick<Found, 'ends' | 'row'>): string => {
  const last = ends.findLast((e) => e.type !== 'task.paused' || !keepsAttempt(e.why));
  if (last === undefined) return row.summary;
  return last.type === 'task.failed' ? last.message : last.type === 'task.paused' ? `paused ${last.why}` : '';
};
/** A refused report nothing settled, on a task that ended waiting on a word — yours, where its checks ended it or it
 *  named a conflict nobody answered (`words.ts awaitsYourWord`), or its goal's settlement on its row (`settledByGoal`) —
 *  with a correction still left to it. A native owner's stays held, as in `attemptHeld`. */
const answerable = (found: Pick<Found, 'state' | 'row' | 'ends'>): boolean =>
  found.state.known && found.state.status === 'failed' && (found.row.ownerToken ?? '') === '' && found.state.retries < KILL.verifyRetries && (awaitsYourWord(endingOf(found)) || settledByGoal(found.row.summary));
/** The owner's own words at the resume that started this run, kept since the task last ended or started: '' for none. */
const TOLD_READ = [...ENDS, 'task.told'] as const;
const ownerAnswer = (store: Store, taskId: string): string => {
  const read = store.events(taskId, ENDS_READ, TOLD_READ);
  if (!read.ok) return '';
  // Past the pauses that keep the attempt as it was: a restart between the door and the start keeps your words.
  const since = read.value.findLastIndex((e) => e.type !== 'task.told' && (e.type !== 'task.paused' || !keepsAttempt(e.why)));
  return read.value.slice(since + 1).filter(ownerResumeWords).at(-1)?.text.trim() ?? '';
};
/** **The word a stopped task waited on settles its refused report, as one correction spent** (the fourth walk,
 *  2026-11-29: a goal's merge step ended "held: test unresolved" when its card went five minutes unanswered, none of its
 *  corrections spent; the goal named `/resume 32 <what holds>`, and no resume of it was ever admitted — nor of a conflict
 *  its goal settled, which `goal-block.ts` resumes). Your own words at the resume, never Briefy's: evidence nothing
 *  settled is never sent back on Briefy's word (`recourse.ts unresolved`); a goal's conflict settlement is the goal's to
 *  make. **Kept with the charge**: an issued correction this run holds, its words built from the record, so its worker is
 *  told them once (`owedCorrection`) — on this run, or on the one that takes it up after a pause no worker started
 *  through (`settledTail`); the door gives that run no carry of them (`goal-waits.ts resumeOn`). Counters only grow:
 *  with none left it stays held. */
const answerHeld = (o: Context, taskId: string, recovery: TaskRow): void => {
  const found = recoveryState(o, taskId), run = taskRetryRun(o.store, taskId);
  if (found === null || run === '') return;
  const { identity, state, row } = found;
  if (!sameTask(recovery, identity, row) || !answerable(found)) return;
  const words = ownerAnswer(o.store, taskId) || settledAnswer(row.summary), sent = settledCarry(words, endingOf(found)).carry;
  if (sent === undefined) return;
  const grant = randomUUID(), saved = twice(() => o.store.keepTaskRetries(identity, state.revision, { ...state, retries: state.retries + 1, status: 'issued', grant, sent, activeRun: run }));
  if (!saved.ok) throw heldError(saved.error.message);
  authorizeTaskRetry(o.store, taskId, grant);
  recordCorrection(o.store, { taskId, taskAt: identity.taskAt, state: saved.value, cause: 'clarification' });
};
/** What a task resumed with something settled is told (plan step 3, `/resume <id> <what holds>`): the retry an answered
 *  conflict gets, after a stop. `summary` is how it ended: one its checks held (`words.ts endedAtChecks`) is told to act
 *  on the words and commit first (S220) — "report as before" had #776's worker report at once, nothing done, and the
 *  same test held it again five minutes later. */
export const settledCarry = (settled: string, summary = ''): { readonly carry?: string } => {
  const said = settled.trim();
  if (said === '') return {};
  if (!endedAtChecks(summary)) return { carry: `This task stopped before. Since then it was settled: ${said}\nGo on with that, and report as before.` };
  return { carry: `This task was held at its checks: ${summary}\nSince then the owner said: ${said}\nAct on that in this turn, and commit what it changes, before you report: the checks run again only on that report, and one with nothing new in it is held the same way.` };
};
/** What a resume cannot carry on, and what does: your word where it waits on one, nothing where nothing does. */
type Bar = { readonly why: string; readonly lift: string; readonly kind: 'word' | 'none' };
const NO_RESUME: Bar = { why: CANNOT_GO_ON, lift: ASK_AGAIN, kind: 'none' };
const WAITS_ON_YOU = 'it waits for your word';
/** The words a resume gives, and whether they are the owner's own (`tell-card.ts whose`). */
type ResumeWords = { readonly text: string; readonly owners: boolean };
export const BARE_RESUME: ResumeWords = { text: '', owners: false };
/** **Why a resume of this stopped row would not be admitted, and what carries it on instead** — read off the attempt
 *  and the record the admission reads (`prepareRetryAdmission`), before one starts, so every door says it and none
 *  answers "resumes" over a task that then stays as it was (the fourth walk: the chat resumed #36 twice and said so, and
 *  each run was held at once). `settles`: an admitted resume whose words settle a hold (`answerHeld`). Null where a
 *  resume may start, or where only its run can tell: a run still closing, the day's ceiling, a route or a slot. */
export const resumeVerdict = (store: Store, row: TaskRow, words: ResumeWords): { readonly bar: Bar | null; readonly settles: boolean } => {
  const found = stoppedRecord(store, row);
  // A clear attempt goes to its run, as it always did: one whose worker is still closing after its pause holds its run
  // until it ends, which the resume waits for (`reopen.ts pausedEnding`); refused here, its row was written a false hold.
  if (found === null || found.state.status === 'clear') return LET_IN;
  if (!answerable(found)) return { bar: takesOver(found, row) ? null : NO_RESUME, settles: false };
  const settles = settledByGoal(row.summary) || (words.owners && words.text.trim() !== '') || ownerAnswer(store, row.id) !== '';
  return { bar: settles ? null : { why: WAITS_ON_YOU, lift: resumeWith(row.id), kind: 'word' }, settles };
};
const LET_IN = { bar: null, settles: false } as const;
/** A stopped row's attempt and record, as the admission reads them; null for a row no resume is barred on. */
const stoppedRecord = (store: Store, row: TaskRow): Found | null => {
  if (row.state !== 'paused' && row.state !== 'failed') return null;
  const read = store.taskRetries(row.id), ends = store.events(row.id, ENDS_READ, ENDS);
  return read.ok && ends.ok ? { ...read.value, row, ends: ends.value } : null;
};
export const resumeBar = (store: Store, row: TaskRow, words: ResumeWords): Bar | null => resumeVerdict(store, row, words).bar;
/** What the door would name to carry a task on where it refuses a plain resume of it (`front-wake.ts`): null where one may start. */
export const resumeLiftOf = (store: Store, taskId: string): string | null => {
  const row = taskIn(store, taskId);
  return row === undefined ? null : resumeBar(store, row, BARE_RESUME)?.lift ?? null;
};

/** What an issued correction said, for the first leg of a run that takes it over: the run that charged it may have ended
 *  before its worker read a word (an allowance hold at the dispatch), and told nothing it would report the same again. Put after the brief, as a
 *  correction's own leg has it, never in its handoff, which is cut to a cap. */
export const owedCorrection = (store: Store, taskId: string): string => {
  const read = requiredRetries(store, taskId).state, sent = read.status === 'issued' ? read.sent ?? '' : '';
  return sent === '' ? '' : `\nYour last report was sent back, and that correction is still to be made. You may have read this already:\n${sent}`;
};

const assertRetryAdmission = (o: Context, taskId: string): void => {
  if (taskRetryRun(o.store, taskId) === '') throw heldError('task retry admission has no current creation owner');
  const held = retryDispatchHold(o.store, taskId);
  if (held !== '') throw heldError(held);
};

export const beginRetryDispatch = (store: Store, taskId: string): string => {
  const held = retryDispatchHold(store, taskId);
  if (held !== '') return held;
  const run = taskRetryRun(store, taskId), read = twice(() => store.taskRetries(taskId));
  if (run === '') return 'worker dispatch has no supervised correction owner';
  if (!read.ok) return read.error.message;
  if (read.value.state.activeRun === run) return '';
  const saved = twice(() => store.keepTaskRetries(read.value.identity, read.value.state.revision, { ...read.value.state, activeRun: run }));
  return saved.ok ? '' : `worker attempt could not be saved: ${saved.error.message}`;
};
/** Logical attempt evidence clears only its retry marker, never physical ownership or spending holds. */
export const finishRetryAttempt = (o: Context, p: Progress, l: Refusals, result: { readonly ok: boolean; readonly error?: string }): void => {
  const current = requiredRetries(o.store, p.taskId);
  if (current.state.status !== 'clear' || startupFailed(result.error ?? '')) return;
  if (l.durable === undefined) return;
  const durable = l.durable, saved = twice(() => o.store.endTaskRetryAttempt(durable.identity, taskRetryRun(o.store, p.taskId)));
  if (!saved.ok) throw heldError(saved.error.message);
};

export const endedStartup = <T>(result: Result<T, string>): Result<T, string> =>
  !result.ok && startupFailed(result.error) ? err(pausedOutcome(`${result.error}; ${STARTUP_UNSETTLED}`)) : result;

export const creationRefusal = (o: Context, taskId: string, at: number | undefined): string | null => {
    if (at === undefined) return null;
    const row = o.store.task(taskId);
    if (!row.ok) return `task creation identity could not be read: ${row.error.message}`;
    return row.value?.at === at ? null : 'the requested task was removed or replaced';
  };

export const prepareRetryAdmission = (o: Context, input: { readonly taskId: string; readonly said: string; readonly mode: Mode; readonly taskAt?: number; readonly recovery?: TaskRow; readonly stopRevision?: number }): string => {
  const identity = creationRefusal(o, input.taskId, input.taskAt);
  if (identity !== null) return identity;
  o.store.ensureTask(input.taskId, input.said, input.mode);
  if (input.recovery !== undefined) { recoverRetryAttempt(o, input.taskId, input.recovery); answerHeld(o, input.taskId, input.recovery); }
  assertRetryAdmission(o, input.taskId);
  return taskStopReason(o.store, input.taskId, input.stopRevision);
};

/** A failed check supports a verification observation, not a semantic root-cause claim. */
export const correctionCause = (v: Verification): 'verification' | 'unknown' =>
  v.checks.some((check) => !check.ok && check.timedOut !== true && check.notChecked !== true && check.warning !== true && check.ungated !== true && check.unrun !== true && check.reused !== true) ? 'verification' : 'unknown';
