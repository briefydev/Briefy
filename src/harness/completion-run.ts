// The runner carries only the receipt reference. Its policy reads the durable evidence when committing done.
import type { CompletionRef } from '../core/completion.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { cleanupHold } from '../workers/cleanup.js';
import { BY_A_RESTART } from '../core/words.js';
import type { Report } from '../workers/report.js';
import { announce, board, pausedBy, pausedOutcome, requestLine, settled, type Progress, type Leg, type TaskRunnerOptions } from './legs.js';
import { keptAfter } from './reopen.js';
import { taskRequest } from '../memory/task-completion.js';
import { ownersWord } from './answers.js';
import { taskIn } from '../memory/store.js';
import { verifyAnswer } from './worker-answer.js';
import { beforeCompletion, completionRevision, completionTidy, recordCompletion, reportedBasis, resentBrief } from './task-completion.js';
import type { Verification } from './verify.js';
import type { Next } from './recourse.js';
import { fromTheUser, taken } from './early-ask.js';
import { deferNativeCompletion } from '../memory/task-owner.js';
import { taskStopReason } from './task-stop.js';
import { CLOSING_TELLS } from './kept-session.js';
import { saveDraft } from './kept-saved.js';
import { sayPublished } from './lands-on.js';

type At = Extract<Awaited<ReturnType<typeof beforeCompletion>>, { readonly ok: true }>['value'];
type End = { readonly touched: boolean; readonly killed: boolean };
type Publication = End & { readonly retired?: true };
type Completions = {
  readonly refused: (p: Progress, why: string) => Next;
  readonly before: (p: Progress) => Promise<Result<At, string>>;
  readonly checked: (p: Progress, proof: { readonly at: At; readonly v: Verification }, next: Next) => Promise<Next>;
  readonly answer: (p: Progress, r: Leg) => Promise<Next>;
  readonly finish: (p: Progress, outcome: Result<Report, string>, end: End) => Promise<Next>;
  readonly closeAfterPublication: (p: Progress, outcome: Result<Report, string>) => Promise<Result<Report, string>>;
};
export const createCompletions = (o: Pick<TaskRunnerOptions, 'store' | 'bus' | 'curator' | 'repo'>, running: () => boolean, told: Map<string, string[]> = new Map(), retire?: (p: Progress) => Promise<void>): Completions => {
  const refs = new Map<string, CompletionRef>();
  const retryRequest = (p: Progress, retry: () => string): Next => {
    refs.delete(p.taskId);
    const saved = board(o, p.taskId, { state: 'running', fromStates: ['running', 'verifying'] });
    return saved.ok ? { retry: retry() } : { outcome: err(saved.error.message) };
  };
  const steered = (p: Progress): Next | null => {
    const messages = taken(told, p.taskId);
    if (messages.length === 0) return null;
    return retryRequest(p, () => fromTheUser(messages));
  };
  const refused = (p: Progress, why: string): Next => {
    const current = taskRequest(o.store, p.taskId);
    if (p.request === undefined || p.request === '' || !current.ok || current.value === p.request) return { outcome: err(why) };
    const pending = steered(p);
    if (pending !== null) return pending;
    const row = taskIn(o.store, p.taskId);
    if (row === undefined) return { outcome: err(why) };
    return retryRequest(p, () => `The accepted request changed. Continue against this request before reporting again:\n${resentBrief(row)}\n${ownersWord(o.store, p.taskId)}`);
  };
  const before = async (p: Progress): Promise<Result<At, string>> => {
    if (p.request === undefined || p.request === '') return err('worker report has no captured request');
    return beforeCompletion(o.store, p.taskId, p.lease.worktree.path, p.request);
  };
  const checked = async (p: Progress, proof: { readonly at: At; readonly v: Verification }, next: Next): Promise<Next> => {
    if (!('outcome' in next) || !next.outcome.ok) return next;
    const pending = steered(p);
    if (pending !== null) return pending;
    const kept = await recordCompletion({ store: o.store, cwd: p.lease.worktree.path, at: proof.at }, next.outcome.value, proof.v);
    const later = steered(p);
    if (later !== null) return later;
    if (!kept.ok) return refused(p, kept.error);
    refs.set(p.taskId, kept.value);
    // **What its checks kept, into your project's Exports/Drafts at once** (`kept-saved.ts`), before the done says so.
    await saveDraft({ store: o.store, bus: o.bus }, p.lease.worktree.repo, { taskId: p.taskId, head: kept.value.head, v: proof.v });
    // Briefy's own word on the pull request, where origin is no GitHub, before the done line says the worker's.
    const report = next.outcome.value;
    await sayPublished({ store: o.store, bus: o.bus, repo: p.lease.worktree.repo }, p.taskId, { head: kept.value.head, request: requestLine(p), said: [report.summary, ...report.open_questions].join('\n') });
    return next;
  };
  const answer = async (p: Progress, r: Leg): Promise<Next> => {
    const result = settled(r);
    if (!result.ok) return { outcome: result };
    const at = await before(p);
    if (!at.ok) return refused(p, at.error);
    const verified = await verifyAnswer(o, { ...p, line: requestLine(p) }, r);
    if (!verified.ok) return { outcome: verified };
    return checked(p, { at: at.value, v: verified.value.verification }, { outcome: ok(verified.value.report) });
  };
  const current = async (p: Progress, ref: CompletionRef | undefined): Promise<boolean> => {
    if (ref === undefined) return false;
    if (!(await completionTidy(p.lease.worktree.path, { mode: p.mode, repo: o.repo }))) return false;
    const revision = await completionRevision(p.lease.worktree.path);
    return revision.ok && revision.value.head === ref.head && revision.value.tree === ref.tree;
  };
  const sessionFor = (p: Progress, result: Result<Report, string>): ReturnType<typeof keptAfter> => {
    const session = keptAfter(p.lease, taskIn(o.store, p.taskId), { outcome: result, basis: reportedBasis(p) });
    if (session !== null) board(o, p.taskId, session);
    return session;
  };
  const announced = (p: Progress, result: Result<Report, string>, session: ReturnType<typeof keptAfter>, completion: CompletionRef | undefined): { readonly outcome: Result<Report, string> } => {
    const saved = announce({ ...o, session, ...(completion === undefined ? {} : { completion }) }, p.taskId, result, p.lease.worker.id);
    if (saved.ok) return { outcome: result };
    announce(o, p.taskId, err(saved.error.message), p.lease.worker.id);
    return { outcome: err(saved.error.message) };
  };
  const retiredHold = (p: Progress, result: Result<Report, string>): Result<never, string> | null => {
    if (!result.ok) return null;
    const stopped = taskStopReason(o.store, p.taskId, p.stopRevision);
    if (stopped !== '') return err(stopped);
    return (told.get(p.taskId)?.length ?? 0) > 0 ? err(pausedOutcome(CLOSING_TELLS)) : null;
  };
  const beforePublication = (p: Progress, result: Result<Report, string>, end: Publication): Next | null => {
    if (end.retired === true) {
      const held = retiredHold(p, result);
      return held === null ? null : announced(p, held, sessionFor(p, held), undefined);
    }
    return result.ok && !end.killed ? steered(p) : null;
  };
  // Consume steering and stage or commit without an await between them.
  const publish = (p: Progress, result: Result<Report, string>, end: Publication, completion: CompletionRef | undefined): Next => {
    const session = sessionFor(p, result);
    // Re-read stop and steering after every retirement await and session save. From here to commit there is
    // no await; a retired lease can only finish or hold, never consume instructions for another turn.
    const pending = beforePublication(p, result, end);
    if (pending !== null) return pending;
    if (!result.ok && !end.touched && !end.killed) return { outcome: result };
    if (result.ok && deferNativeCompletion(o.store, p.taskId, {
      check: async () => (await current(p, completion)) ? ok(undefined) : err('completion revision no longer matches its evidence'),
      publish: (checked) => {
        const stopped = taskStopReason(o.store, p.taskId, p.stopRevision);
        const final = !running() ? err(BY_A_RESTART) : stopped !== '' ? err(stopped) : checked;
        const saved = announce({ ...o, session, ...(completion === undefined ? {} : { completion }) }, p.taskId, final.ok ? result : final, p.lease.worker.id);
        if (saved.ok) return ok(final);
        const refused = err(saved.error.message);
        const failed = announce(o, p.taskId, refused, p.lease.worker.id);
        return failed.ok ? ok(refused) : failed;
      },
    })) {
      const staged = board(o, p.taskId, { lastAction: 'Confirming native execution shutdown.' });
      return { outcome: staged.ok ? result : err(staged.error.message) };
    }
    return announced(p, result, session, completion);
  };
  const beforeRetirement = (p: Progress, result: Result<Report, string>, end: End): Next | null => result.ok && !end.killed ? steered(p) : null;
  const retiredResult = async (p: Progress, result: Result<Report, string>, end: End): Promise<{ readonly result: Result<Report, string>; readonly end: End }> => {
    const ended = await tryCatch(() => retire?.(p) ?? Promise.resolve());
    if (!ended.ok) return { result: err(cleanupHold(ended.error)), end: { ...end, touched: true } };
    // Instructions received while closing wait for the saved session, which reads them from the saved tells when it
    // is reopened; a closed worker gets no new turn.
    const later = result.ok && (told.get(p.taskId)?.length ?? 0) > 0;
    return later ? { result: err(pausedOutcome(CLOSING_TELLS)), end: { ...end, touched: true } } : { result, end };
  };
  const retiredArtifact = async (p: Progress, result: Result<Report, string>, completion: CompletionRef | undefined): Promise<Result<Report, string>> =>
    result.ok && !(await current(p, completion)) ? err(pausedOutcome('its checkout changed while its worker was closing; its report needs checking again')) : result;
  // The runner read `killed` before the close. A stop that lands during it is said like any other, whatever the leg
  // did: an untouched failure left unannounced with a stop on its row would say `verifying` for good.
  const stoppedBy = (p: Progress, end: End): boolean => end.killed || taskStopReason(o.store, p.taskId, p.stopRevision) !== '';
  const mayRetire = (p: Progress): boolean => running() && retire !== undefined && p.lease.worker.closesLeg !== true;
  // A pause that is said is said before its worker closes: a slow close on a busy host must not hide that the task
  // waits. The close is still awaited here. One that fails holds this run, and the pool reconciles it before the
  // task's next worker starts; the row keeps the pause it was given. Failures and success close first.
  const saidWaiting = (result: Result<Report, string>, end: End): boolean => !result.ok && pausedBy(result.error) !== null && (end.touched || end.killed);
  const afterClose = (p: Progress): Result<never, string> | null => {
    if (!running()) return err(BY_A_RESTART);
    // A native leg that failed untouched has not said its outcome yet. Confirm its stop after close too, while
    // leaving terminal rows and a row already queued by owner resume alone. Failed close still keeps the hold.
    const row = taskIn(o.store, p.taskId);
    if (row === undefined || !['paused', 'running', 'verifying'].includes(row.state) || (row.stopReason ?? '') === '') return null;
    const stopped = taskStopReason(o.store, p.taskId);
    if (stopped === '') return null;
    const saved = announce({ ...o, ownerStop: true }, p.taskId, err(stopped), p.lease.worker.id);
    return err(saved.ok ? stopped : saved.error.message);
  };
  const closeAfterPublication = async (p: Progress, outcome: Result<Report, string>): Promise<Result<Report, string>> => {
    await retire?.(p);
    if (!running()) return outcome;
    const stopped = afterClose(p);
    if (stopped !== null) return stopped;
    // Native success is staged until owner release. Read its close-time tells before the runner clears them;
    // a pause here keeps the accepted cursor and prevents that staged report from being published as done.
    const pending = retiredHold(p, outcome);
    return pending === null ? outcome : announced(p, pending, sessionFor(p, pending), undefined).outcome;
  };
  const pausedBeforeClose = async (p: Progress, result: Result<Report, string>, end: End, completion: CompletionRef | undefined): Promise<Next> => {
    const said = publish(p, result, end, completion);
    const ended = await tryCatch(() => retire?.(p) ?? Promise.resolve());
    if (!ended.ok) return { outcome: err(cleanupHold(ended.error)) };
    const stopped = afterClose(p);
    return stopped === null ? said : { outcome: stopped };
  };
  const finish = async (p: Progress, outcome: Result<Report, string>, end: End): Promise<Next> => {
    const completion = refs.get(p.taskId);
    refs.delete(p.taskId);
    const result = outcome.ok && !(await current(p, completion)) ? err('completion revision no longer matches its evidence') : outcome;
    // Native completion already waits on durable retirement. Other routes close before publishing done.
    if (mayRetire(p)) {
      if (saidWaiting(result, end)) return pausedBeforeClose(p, result, end, completion);
      const pending = beforeRetirement(p, result, end);
      if (pending !== null) return pending;
      const ended = await retiredResult(p, result, end);
      const checked = await retiredArtifact(p, ended.result, completion);
      return running() ? publish(p, checked, { touched: ended.end.touched || checked !== ended.result, killed: stoppedBy(p, ended.end), retired: true }, completion) : { outcome: err(BY_A_RESTART) };
    }
    return running() ? publish(p, result, end, completion) : { outcome: err(BY_A_RESTART) };
  };
  return { before, checked, answer, finish, refused, closeAfterPublication };
};
