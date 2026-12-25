// The handover a switch ends in (R15, g22): a `/switch` or a served model that changed under the task — checkpoint, then a
// fresh session on it — or a session that stopped answering, whose conversation the next worker takes up where it can. A
// full context is none: the CLI compacts its own session. The runner decides *when* a task rotates; this is what one is.
//
// Three things it holds to, each a way the old rotation let a task down:
//   - **The checkpoint is on the row before the next worker exists.** A save that fails starts nothing: the task pauses
//     with the reason said, the checkpoint is kept here, and `/resume` saves it again and goes on from it — a
//     continuation from a row that never got the checkpoint is a worker that redoes the work, or skips it.
//   - **The task holds the next worker from the moment it exists.** A kill or a tell said while its brief is built
//     reaches that worker, never the one being closed.
//   - **A fresh session reads the whole checkpoint**, from its checkout's handoff file (`handedOn`). `handoff(cp, prev)` leaves out what did not change since the last
//     checkpoint, which only the session that read that one has seen — the next has no transcript to find it in.
import { err, ok, type Result } from '../core/result.js';
import { waitFor } from '../core/wait.js';
import type { Leased } from '../workers/pool.js';
import { handedTo } from './reopen.js';
import { emptyCheckpoint, type Checkpoint } from '../workers/report.js';
import { board, pausedOutcome, type Leg, type Paused, type Progress, type TaskRunnerOptions } from './legs.js';
import { waiting } from './row-news.js';
import { splitSpec } from './spec.js';
import { modelOnRow, type Wanted } from './task-switch.js';
import { switchedLease } from './task-routing.js';

type Deps = { readonly o: TaskRunnerOptions; readonly active: Map<string, Leased> };

export type Rotation = {
  /** The task on a fresh worker from `paused`'s checkpoint — or, the checkpoint unsaved or unusable, a pause that says
   *  why and starts nothing. `to`: the adapter and model a switch asked for; null keeps the lease's. */
  readonly rotate: (p: Progress, paused: Paused, to: Wanted | null) => Promise<Result<Progress, string>>;
  /** The checkpoint a failed save left here, saved again now — what `/resume` goes on from before the row's. */
  readonly held: (taskId: string) => Checkpoint | undefined;
};

/** Why a checkpoint is no ground for a continuation: it names neither the planned work nor anything left — '' when it does. */
export const unusable = (cp: Checkpoint): string => (cp.goal.trim() === '' && cp.remaining.length === 0 ? 'its checkpoint named neither the planned work nor what is left' : '');

/** **A handover the verifier's send-back would have called off** (g22): a ceiling, or a switch, was pending, and the
 *  checkpoint ask came back a report the verifier sent back. Sent back to the same session, it grew on — so the next
 *  worker takes it over, told the report's own summary and decisions and the note it was sent back with. */
export const sentBack = (p: Pick<Progress, 'line' | 'prev'>, r: Pick<Leg, 'output' | 'contextTokens' | 'window'>, note: string): Paused => {
  const report = r.output?.kind === 'report' ? r.output : null;
  const was = p.prev ?? emptyCheckpoint({ goal: splitSpec(p.line).line });
  const cp: Checkpoint = { ...was, done: [...was.done, ...(report === null ? [] : [report.summary])], decisions: [...was.decisions, ...(report?.decisions ?? [])], remaining: [`the verifier sent the last report back: ${note}`, ...was.remaining], needs_answer: [], open_questions: [] };
  return { cp, contextTokens: r.contextTokens, window: r.window };
};

export const createRotation = ({ o, active }: Deps): Rotation => {
  const unsaved = new Map<string, Checkpoint>();
  /** The checkpoint on the row, or why it is not: what the store said. */
  const save = (taskId: string, cp: Checkpoint): Result<void, Error> => o.store.updateTask(taskId, { checkpoint: JSON.stringify(cp) });
  return {
    held: (taskId) => {
      const cp = unsaved.get(taskId);
      if (cp !== undefined && save(taskId, cp).ok) unsaved.delete(taskId);
      return cp;
    },
    rotate: async (p, paused, to) => {
      const { cp, contextTokens } = paused;
      const refused = unusable(cp);
      if (refused !== '') return err(pausedOutcome(refused));
      const saved = save(p.taskId, cp);
      if (!saved.ok) {
        unsaved.set(p.taskId, cp);
        return err(pausedOutcome(`its checkpoint could not be saved: ${saved.error.message}`));
      }
      unsaved.delete(p.taskId);
      // The checkpoint is saved: a session that stopped answering is replaced from it, as often as it goes silent —
      // a restart is a recovery, never a reason to pause the task (owner, 2026-12-13).
      const next = await switchedLease(o.store, p.taskId, o.pool.rotate(p.lease, to?.adapter ?? null, to?.model, paused), o.pool.park);
      if (!next.ok) return next;
      // Before anything is said of it: whoever hears `worker.rotated` and stops the task stops this worker.
      active.set(p.taskId, next.value);
      o.bus.emit({ type: 'worker.rotated', taskId: p.taskId, from: p.lease.worker.id, to: next.value.worker.id, contextTokens: contextTokens ?? 0, adapter: next.value.adapter, ...(next.value.model === null ? {} : { model: next.value.model }) });
      // The row names the model it moved to (row 50): a switch to another adapter kept the one before's on it.
      board(o, p.taskId, { workerId: next.value.worker.id, adapter: next.value.adapter, ...modelOnRow(next.value, p.lease.adapter) });
      if (paused.why !== undefined) waiting(o, p.taskId, `${paused.why}; the next worker goes on from its checkout`, { wait: waitFor.vendor(next.value.adapter) });
      // The watch travels with the task, it is not re-made for the session (27.1 row 1.29): its legs and
      // tokens are the task's, whichever session spent them.
      p.watch.rotated();
      return ok({ ...p, retaken: next.value.worker.resumed !== undefined, lease: next.value, handoffText: await handedTo(p.lease, next.value, cp), prev: cp, rotations: p.rotations + 1 });
    },
  };
};
