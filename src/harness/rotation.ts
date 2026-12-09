// The handover a context at its ceiling ends in (R15, g22): checkpoint, then a fresh session on that checkpoint — never
// compaction, and never the same session growing on. It sits apart from `tasks.ts` because that file is at its line
// cap (R6), the same trade `parking.ts` made: the runner decides *when* a task rotates, and this is what one rotation is.
//
// Three things it holds to, each a way the old rotation let a task down:
//   - **The checkpoint is on the row before the next worker exists.** A save that fails starts nothing: the task pauses
//     with the reason said, the checkpoint is kept here, and `/resume` saves it again and goes on from it — a
//     continuation from a row that never got the checkpoint is a worker that redoes the work, or skips it.
//   - **The task holds the next worker from the moment it exists.** A kill or a tell said while its brief is built
//     reaches that worker, never the one being closed.
//   - **A fresh session reads the whole checkpoint**, from its checkout's handoff file (`handedOn`). `handoff(cp, prev)` leaves out what did not change since the last
//     checkpoint, which only the session that read that one has seen — the next has no transcript to find it in.
import { KILL } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import type { Leased } from '../workers/pool.js';
import { handedTo } from './reopen.js';
import { emptyCheckpoint, type Checkpoint } from '../workers/report.js';
import { board, pausedOutcome, type Leg, type Paused, type Progress, type TaskRunnerOptions } from './legs.js';
import { splitSpec } from './spec.js';
import { modelOnRow, type Wanted } from './task-switch.js';
import { switchedLease } from './task-routing.js';
import { inCheckout, workNow } from './work-now.js';

type Deps = { readonly o: TaskRunnerOptions; readonly active: Map<string, Leased> };

const MINUTE_MS = 60_000;

/** The checkout as a session left it — its HEAD, and its files as `/done` would commit them (`work-now.ts workNow`),
 *  one git tree: what a session that got work done moves, and one the vendor stalled on leaves where it was. The tree
 *  holds every file's content, so an edit to a new file moves it and a diff of any size is read whole — a buffered
 *  `diff` past 1 MiB, or the new files read by name, stood still while the work moved (review #2879). Briefy's own
 *  files are left out, so the handoff written at each hand-over moves none of it. A read that fails is one mark, never
 *  its error: the error names the throwaway index each read is built in, so an unreadable checkout read as progress
 *  every time and its stalled sessions restarted for ever. A broken checkout stands still. */
const UNREAD = 'unread';
const checkoutAt = async (dir: string): Promise<string> => {
  const reads = await Promise.all([inCheckout(dir, ['rev-parse', 'HEAD']), workNow(dir)]);
  return reads.map((r) => (r.ok ? r.value : UNREAD)).join('\0');
};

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
  const cp: Checkpoint = { ...was, done: [...was.done, ...(report === null ? [] : [report.summary])], decisions: [...was.decisions, ...(report?.decisions ?? [])], remaining: [`the verifier sent the last report back: ${note}`, ...was.remaining], open_questions: [] };
  return { cp, contextTokens: r.contextTokens, window: r.window };
};

export const createRotation = ({ o, active }: Deps): Rotation => {
  const unsaved = new Map<string, Checkpoint>();
  /** When each task's latest hand-overs were made, newest last (`KILL.quickRotations`). */
  const handed = new Map<string, readonly number[]>();
  /** The task's hand-overs with this one, and whether they came too fast: each inside `KILL.quickRotationMs` of the one
   *  before. Too fast is said once and starts again: the pause it ends in is the person's to resume. */
  const tooFast = (taskId: string): boolean => {
    const at = [...(handed.get(taskId) ?? []), Date.now()].slice(-KILL.quickRotations);
    const fast = at.length === KILL.quickRotations && at.every((t, i) => i === 0 || t - (at[i - 1] ?? 0) < KILL.quickRotationMs);
    if (fast) handed.delete(taskId);
    else handed.set(taskId, at);
    return fast;
  };
  /** The checkpoint on the row, or why it is not: what the store said. */
  const save = (taskId: string, cp: Checkpoint): Result<void, Error> => o.store.updateTask(taskId, { checkpoint: JSON.stringify(cp) });
  /** Each task's sessions in a row the clock replaced (`Paused.fresh`) with the checkout where the one before left it,
   *  and that checkout: a stalled session is charged as an ask, so no leg cap, budget or stuck-repeat kill ever reads
   *  it, and a vendor that stays down took a new one every turn limit for ever (review of #2690). Whether the session
   *  made a call or billed a request first is not read (`touched`, re-check of #2794): a vendor that answers once and
   *  then stalls is just as down. A commit or a changed diff starts the count again; the bound, like `tooFast`, is a pause. */
  const stalled = new Map<string, { readonly n: number; readonly at: string }>();
  const silenced = async (p: Progress, paused: Paused): Promise<boolean> => {
    if (paused.fresh !== true) {
      stalled.delete(p.taskId);
      return false;
    }
    const at = await checkoutAt(p.lease.worktree.path);
    const was = stalled.get(p.taskId);
    const n = was === undefined || was.at === at ? (was?.n ?? 0) + 1 : 1;
    if (n < KILL.silentSessions) stalled.set(p.taskId, { n, at });
    else stalled.delete(p.taskId);
    return n >= KILL.silentSessions;
  };
  /** Why this hand-over starts no next session, or '' when it may. */
  const halted = async (p: Progress, paused: Paused): Promise<string> => {
    if (await silenced(p, paused)) return `${String(KILL.silentSessions)} sessions in a row${p.lease.model === null ? '' : ` on ${p.lease.model}`} stopped answering past the turn limit with nothing new in the checkout: the vendor is down or the worker never starts — /resume goes on from the checkpoint in its checkout`;
    if (paused.fresh !== true && tooFast(p.taskId)) return `${String(KILL.quickRotations)} fresh workers in a row each filled their context within ${String(Math.round(KILL.quickRotationMs / MINUTE_MS))} min: the hand-over is not keeping it small — /resume goes on from the checkpoint, or split the task`;
    return '';
  };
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
      // The checkpoint is saved: `/resume` goes on from it.
      const halt = await halted(p, paused);
      if (halt !== '') return err(pausedOutcome(halt));
      const next = await switchedLease(o.store, p.taskId, o.pool.rotate(p.lease, to?.adapter ?? null, to?.model), o.pool.park);
      if (!next.ok) return next;
      // Before anything is said of it: whoever hears `worker.rotated` and stops the task stops this worker.
      active.set(p.taskId, next.value);
      o.bus.emit({ type: 'worker.rotated', taskId: p.taskId, from: p.lease.worker.id, to: next.value.worker.id, contextTokens: contextTokens ?? 0, adapter: next.value.adapter, ...(next.value.model === null ? {} : { model: next.value.model }) });
      // The row names the model it moved to (row 50): a switch to another adapter kept the one before's on it.
      board(o, p.taskId, { workerId: next.value.worker.id, adapter: next.value.adapter, ...modelOnRow(next.value, p.lease.adapter) });
      // The watch travels with the task, it is not re-made for the session (27.1 row 1.29): `maxLegs` and
      // `maxTaskTokens` bound a *task*, and a fresh one every rotation is what made a task that rotates every
      // twelve legs unbounded — now that the daemon itself asks for rotations, that loop had a motor.
      p.watch.rotated();
      return ok({ ...p, lease: next.value, handoffText: await handedTo(p.lease, next.value, cp), prev: cp, rotations: p.rotations + 1 });
    },
  };
};
