import type { Verification } from './verify.js';
import { recordCorrection } from './request-diagnostics.js';
import type { RequestCause } from '../core/events.js';
import type { Mode } from '../core/intent.js';
import { taskStopReason } from './task-stop.js';
// The existing refusal loop keeps its state; durable admission owns its counters and live-run grant.
import { randomUUID } from 'node:crypto';
import { authorizeTaskRetry, taskRetryGrant, taskRetryRun } from '../memory/task-owner.js';
import type { RetryIdentity, RetryState } from '../memory/task-retries.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import type { Next, Refusals } from './recourse.js';
import { err, type Result } from '../core/result.js';
import { KILL } from '../core/budgets.js';
import { CORRECTION_HELD as HOLD, endedAtChecks, RETRIES_SPENT } from '../core/words.js';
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
/** **A retry the owner asked for always runs** (2026-12-16): the count bounds what Briefy sends back by itself, and the
 *  card offered "retry" that it then refused. Their word starts it over; the failure last seen is kept, so the same
 *  one again asks them again. */
export const renewAttempts = (o: Context, p: Pick<Progress, 'taskId' | 'request' | 'stopRevision'>, l: Refusals): void => {
  if (l.retries < KILL.verifyRetries) return;
  if (l.durable === undefined) { l.retries = 0; return; }
  const { identity, state } = refreshed(o, p, l.durable), { refused } = l;
  const saved = twice(() => o.store.freshTaskRetries(identity, state.revision));
  if (!saved.ok) throw heldError(saved.error.message);
  l.durable = { identity, state: saved.value };
  Object.assign(l, saved.value);
  keepRefusals(o, p, l, { status: 'failed', grant: '', refused, activeRun: state.activeRun });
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
/** **A resume always starts** (owner, 2026-12-15). It used to be refused wherever an earlier run's corrections were spent
 *  or left unsettled — "nothing can carry it on, ask for the work again" — so a task stopped by Briefy's own count could
 *  not be carried on by the person who owned it. A correction charged and worded but never made is taken up as it stands,
 *  so its worker is told it (`owedCorrection`); any other attempt starts over, its counters new. */
const owes = (state: RetryState): boolean => state.status === 'issued' && state.grant !== '' && (state.sent ?? '') !== '';
/** The row a resume read is the task as it stands: created at the same moment, with the same brief. */
const sameTask = (recovery: TaskRow, identity: RetryIdentity, row: TaskRow): boolean =>
  recovery.at === identity.taskAt && recovery.brief === row.brief && recovery.taskHash === row.taskHash;
export const recoverRetryAttempt = (o: Context, taskId: string, recovery: TaskRow): void => {
  const read = o.store.taskRetries(taskId), row = taskIn(o.store, taskId), run = taskRetryRun(o.store, taskId);
  if (!read.ok || row === undefined || run === '' || (row.ownerToken ?? '') !== '' || !sameTask(recovery, read.value.identity, row)) return;
  const { identity, state } = read.value;
  if (state.activeRun === run) return;
  const saved = twice(() => (owes(state) ? o.store.keepTaskRetries(identity, state.revision, { ...state, activeRun: run }) : o.store.freshTaskRetries(identity, state.revision)));
  if (!saved.ok) throw heldError(saved.error.message);
  if (saved.value.status === 'issued') authorizeTaskRetry(o.store, taskId, saved.value.grant);
};
/** What a task resumed with something settled is told (plan step 3, `/resume <id> <what holds>`): the retry an answered
 *  conflict gets, after a stop. `summary` is how it ended: one its checks held (`words.ts endedAtChecks`) is told to act
 *  on the words and commit first (S220) — "report as before" had #776's worker report at once, nothing done, and the
 *  same test held it again five minutes later. */
export const settledCarry = (settled: string, summary = ''): { readonly carry?: string } => {
  const said = settled.trim(), checks = endedAtChecks(summary);
  if (said === '') return checks ? { carry: `This task was held at its checks: ${summary}\nFix that in this turn, and commit what it changes, before you report: the checks run again on that report.` } : {};
  if (!checks) return { carry: `This task stopped before. Since then it was settled: ${said}\nGo on with that, and report as before.` };
  return { carry: `This task was held at its checks: ${summary}\nSince then the owner said: ${said}\nAct on that in this turn, and commit what it changes, before you report: the checks run again only on that report, and one with nothing new in it is held the same way.` };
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
  !result.ok && startupFailed(result.error) ? err(pausedOutcome(result.error)) : result;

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
  if (input.recovery !== undefined) { recoverRetryAttempt(o, input.taskId, input.recovery); }
  assertRetryAdmission(o, input.taskId);
  return taskStopReason(o.store, input.taskId, input.stopRevision);
};

/** A failed check supports a verification observation, not a semantic root-cause claim. */
export const correctionCause = (v: Verification): 'verification' | 'unknown' =>
  v.checks.some((check) => !check.ok && check.timedOut !== true && check.notChecked !== true && check.warning !== true && check.ungated !== true && check.unrun !== true && check.reused !== true) ? 'verification' : 'unknown';
