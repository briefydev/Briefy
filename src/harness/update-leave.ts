// A task left where it stands at an update's deadline (scale step 4; the owner 2026-10-23: "Checkpoint, then cut" and
// "Re-check at boot"). An update asks every worker for its checkpoint at once (`safe-update.ts`); two minutes on, the old
// daemon stops anyway, and what still works is cut: its row paused for the update, so the next daemon takes it up by
// itself (`restart.ts pausedForUpdate`). A task cut while its checks ran keeps the report they were checking, in a file
// of its own beside the store, and the next daemon runs those checks again on it — no new worker step.
// Once a task is left, nothing the runner still says of it is kept: its leg or its checks ending as the daemon goes
// would have overwritten the pause with a failure.
// **A stop leaves every task as a crash would** (stop means pause): a SIGTERM — a reboot, the supervisor, `kill` — closed
// the pool under each running task, and the runner wrote it failed ("the pool for this repo has closed", "The installed
// CLI chat is closed."): nine at once at the 2026-10-29 02:40 reboot, each then a person's `/resume`, while a daemon
// killed outright left its rows running and the next boot paused and went on with them (`restart.ts cutShort`, E58).
// At a stop the runner says nothing more of any task, so the store is what that crash leaves, and the boot's one way
// takes it up.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EventBus } from '../core/events.js';
import { OWNER_ONLY, paths } from '../core/paths.js';
import { attempt, err, tryCatch } from '../core/result.js';
import { FOR_AN_UPDATE, resumeLift } from '../core/words.js';
import type { Store } from '../memory/store.js';
import { z } from 'zod';
import { taskRequest } from '../memory/task-completion.js';
import { reportSchema, type Report } from '../workers/report.js';
import { pausedOutcome } from './legs.js';
import { rowSaved } from './row-news.js';

const savedReport = z.object({ report: reportSchema, request: z.string().min(1) });
export type SavedReport = z.infer<typeof savedReport>;
const PRIVATE_DIR = 0o700;
const fileOf = (taskId: string, home: string): string => join(home, 'rechecks', `${taskId}.json`);

/** The store and the bus the runner writes through, saying nothing more of a task once it is left. */
const live = (target: object, key: string | symbol, at: unknown): unknown => { const value: unknown = Reflect.get(target, key, at); return value; };

const leavingGuard = (o: { readonly store: Store; readonly bus: EventBus }, left: (taskId: string) => boolean): { readonly store: Store; readonly bus: EventBus } => {
  const updateTask: Store['updateTask'] = (id, patch) => (left(id) ? { ok: true, value: undefined } : o.store.updateTask(id, patch));
  const writeRowEvent: Store['writeRowEvent'] = (write, event, publish) => write.kind === 'task' && left(write.id)
    ? err(new Error('this run left its work for the next boot'))
    : o.store.writeRowEvent(write, event, publish);
  const keepTaskRetries: Store['keepTaskRetries'] = (identity, revision, state) => left(identity.taskId)
    ? err(new Error('this run left its correction limits for the next boot')) : o.store.keepTaskRetries(identity, revision, state);
  const emit: EventBus['emit'] = (e, opts) => ('taskId' in e && typeof e.taskId === 'string' && left(e.taskId) ? null : o.bus.emit(e, opts));
  // Every other call reaches the store and the bus as they are now, never a copy taken when the runner was made.
  return {
    store: new Proxy(o.store, { get: (target, key, at: unknown): unknown => (key === 'updateTask' ? updateTask : key === 'writeRowEvent' ? writeRowEvent : key === 'keepTaskRetries' ? keepTaskRetries : live(target, key, at)) }),
    bus: new Proxy(o.bus, { get: (target, key, at: unknown): unknown => (key === 'emit' ? emit : live(target, key, at)) }),
  };
};

/** The task left: its row paused for the update, said once, and the report its checks were on kept for the next daemon. */
const leaveTask = async (o: { readonly store: Store; readonly bus: EventBus; readonly home?: string }, taskId: string, checking: SavedReport | undefined, why: string): Promise<void> => {
  const row = o.store.task(taskId);
  if (!rowSaved(o.bus, taskId, row)) throw row.error;
  if (row.value === null) throw new Error(`no task #${taskId}`);
  const current = row.value;
  if (current.state === 'paused' && current.summary !== pausedOutcome(why)) return;
  // Keep the verifier's report before saying it can be recovered. A refused save leaves the row intact.
  if (checking !== undefined) {
    const file = fileOf(taskId, o.home ?? paths.home);
    const kept = await tryCatch(async () => {
      await mkdir(join(file, '..'), { recursive: true, mode: PRIVATE_DIR });
      await writeFile(file, JSON.stringify(checking), { mode: OWNER_ONLY });
    });
    if (!rowSaved(o.bus, taskId, kept)) throw kept.error;
  }
  const saved = o.store.writeRowEvent({ kind: 'task', id: taskId, expectedState: current.state, patch: { state: 'paused', fromStates: ['queued', 'running', 'verifying', 'paused'], summary: pausedOutcome(why) } },
    { type: 'task.paused', taskId, why, lift: resumeLift(taskId), repo: current.repo ?? '', at: Date.now() }, o.bus.inject);
  if (!rowSaved(o.bus, taskId, saved)) throw saved.error;
};

/** The report a task's checks were cut on, taken once: the file goes as it is read. None where there is none, or it
 *  does not read as a report — the task then resumes from its checkpoint as any other. */
export const recheckOf = async (taskId: string, home: string = paths.home, request?: string): Promise<SavedReport | undefined> => {
  const file = fileOf(taskId, home);
  const read = await tryCatch(() => readFile(file, 'utf8'));
  if (!read.ok) return undefined;
  await rm(file, { force: true });
  const parsed = attempt(() => savedReport.safeParse(JSON.parse(read.value)));
  return parsed.ok && parsed.value.success && parsed.value.data.request === request ? parsed.value.data : undefined;
};

/** A recovered report is useful only while its saved request still matches the durable task. */
export const recheckTask = async (store: Store, id: string, home?: string): Promise<SavedReport | undefined> => {
  const request = taskRequest(store, id);
  if (!request.ok) throw request.error;
  return recheckOf(id, home, request.value);
};

/** The runner's side (`tasks.ts`): the store and bus it writes through; the report each task's checks are on while they
 *  run (`checking`, then `checked`); the deadline's leave; and the daemon's stop, after which nothing it says of any task
 *  is kept, so each is left as a crash leaves it for the next boot. */
export const createLeaving = (o: { readonly store: Store; readonly bus: EventBus; readonly home?: string; readonly beforeLeave?: (taskId: string, why: string) => Promise<void> }): { readonly guard: { readonly store: Store; readonly bus: EventBus }; readonly checking: (taskId: string, report: Report, request: string) => void; readonly checked: (taskId: string) => void; readonly leave: (taskId: string, why?: string) => Promise<void>; readonly stop: () => void } => {
  const left = new Set<string>();
  const leaving = new Map<string, Promise<void>>();
  const reports = new Map<string, SavedReport>();
  let stopped = false;
  return {
    guard: leavingGuard(o, (taskId) => stopped || left.has(taskId)),
    checking: (taskId, report, request) => { if (request === '') reports.delete(taskId); else reports.set(taskId, { report, request }); },
    checked: (taskId) => { reports.delete(taskId); },
    leave: (taskId, why = FOR_AN_UPDATE) => {
      const pending = leaving.get(taskId);
      if (pending !== undefined) return pending;
      left.add(taskId);
      const checking = reports.get(taskId);
      const ended = o.beforeLeave === undefined ? leaveTask(o, taskId, checking, why) : o.beforeLeave(taskId, why).then(() => leaveTask(o, taskId, checking, why));
      leaving.set(taskId, ended);
      return ended;
    },
    stop: () => { stopped = true; },
  };
};
