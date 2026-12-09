// P16's one hand-back: what happens when Briefy's own light worker cannot get a report past the verifier.
//
// It lives beside the runner rather than inside it because `tasks.ts` is at its line cap (R6, §23.5) and this is
// a decision of its own — one worth reading next to the rule it enforces: **once**. A light worker is preferred
// for a small, well-specified task (`light.ts`); when that reading turns out to have been wrong, the task goes
// to the vendor's worker with the same spec and the checks that refused the first report, and that is the end of
// it. A second hand-back would be a loop, and there is no third kind of worker to hand it to.
import type { EventBus } from '../core/events.js';
import { attempt, err, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import { taskStopReason } from './task-stop.js';
import type { Report } from '../workers/report.js';
import type { Placement } from './assign.js';
import { afterLight } from './light.js';
import { KILL } from '../core/budgets.js';
import { taskRetryRun } from '../memory/task-owner.js';
import { grantRefusal, loadedRefusals } from './retry-limits.js';
import { wasRefused } from './verify.js';

export type HandBack = {
  readonly bus: EventBus;
  readonly taskId: string;
  /** Every placement the ranking offered, so the worker that takes over is the one it would have used anyway. */
  readonly order: readonly Placement[];
  /** The placement whose attempt just ended, and how it ended. */
  readonly pick: Placement;
  readonly outcome: Result<Report, string>;
  /** Run the task again on this placement, telling it what the light worker's report was refused for. */
  readonly retake: (pick: Placement, carry: string) => Promise<Result<Report, string>>;
};

const matchingRefusal = (row: ReturnType<Store['task']>, refusal: string): boolean =>
  wasRefused(refusal) && row.ok && row.value?.state === 'failed' && row.value.summary === refusal;
const remainingCorrection = (l: ReturnType<typeof loadedRefusals>, run: string): boolean =>
  run !== '' && l.durable?.state.activeRun === run && l.durable.state.status === 'failed' &&
  l.refused !== '' && l.retries === KILL.verifyRetries - 1;

/** The current run may retry its own failed light attempt, never a stopped or replaced owner. */
export const requeueLight = (store: Store, taskId: string, stopRevision: number | undefined, refusal?: string): Result<void, string> => {
  if (refusal !== undefined) {
    const granted = attempt(() => {
      const l = loadedRefusals({ store }, taskId), run = taskRetryRun(store, taskId);
      const row = store.task(taskId);
      // The light worker's repeated verifier refusal may spend the final shared correction, once.
      // An old run, ordinary resume, or a spent allowance cannot mint another hand-back.
      if (!matchingRefusal(row, refusal) || !remainingCorrection(l, run)) throw new Error('light-worker hand-back has no remaining current verification correction');
      grantRefusal({ store }, { taskId, ...(stopRevision === undefined ? {} : { stopRevision }) }, l, { retries: KILL.verifyRetries });
    });
    if (!granted.ok) return err(granted.error.message);
  }
  const saved = store.transaction(() => attempt(() => {
    const stopped = taskStopReason(store, taskId, stopRevision);
    if (stopped !== '') throw new Error(stopped);
    // updateTask retains the run's existing owner-generation CAS through taskOwnerPatch.
    const queued = store.updateTask(taskId, { state: 'queued', fromStates: ['failed'] });
    if (!queued.ok) throw queued.error;
  }));
  return saved.ok ? saved : err(saved.error.message);
};

/** The task's outcome — unless it is a light worker's report the verifier would not take, in which case the
 *  vendor's worker takes the task over and *its* outcome is the task's.
 *
 *  Only that ending, and only from the light placement: a light worker that was killed, that never started, or
 *  that failed on its own is a failure like any other and is announced as one. The alert is emitted from here
 *  because the change of worker and the reason for it are the same fact — a row that changes worker without
 *  saying why is the shape of every phantom-row defect in §25. */
export const handBack = async (o: HandBack): Promise<Result<Report, string>> => {
  if (o.pick.light !== true || o.outcome.ok || !wasRefused(o.outcome.error)) return o.outcome;
  const pick = o.order.find((p) => p.light !== true);
  if (pick === undefined) return o.outcome;
  o.bus.emit({ type: 'task.alert', taskId: o.taskId, kind: 'rotate', detail: `${o.pick.adapter} → ${pick.adapter} · the verifier would not take a lighter worker's report` });
  return o.retake(pick, afterLight(o.outcome.error));
};
