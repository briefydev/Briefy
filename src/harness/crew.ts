// A finished row leaves the crew when the owner says so, and not before: its diff stands behind it.
// The removal is theirs, and it is one fact written once: `dismissed_at` on the row, so the next client reads the same
// crew, and `task.dismissed` on the bus in the same call, so the open one drops the row now (R29). Nothing else
// about the task changes — `/report` and `/diff` know it, `/merge` takes it, its tab stands. A task that
// starts again is back in the crew (`tasks.ts` writes 0 on the start), because a worker is on it.
//
// **A task waiting on one you removed goes with it** (the owner, 2026-10-13: "I have removed those workers myself").
// A blocked row behind a removed task that stopped leaves with it, and so does
// what waits on that row. A task you stopped counts as removed (the board shows neither): what its goal blocks behind it
// leaves the moment it is blocked (`goal-block.ts`). It stays `blocked`: should the task it waits on be resumed and finish, it
// runs, back in the crew. The tasks after a finished one stay, and so do those behind a task that failed on its own.
import type { EventBus } from '../core/events.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { err, ok, type Result } from '../core/result.js';
import { plural, stoppedBy } from '../core/words.js';
import { FAILED_STATES, idsOf } from './landing.js';
import { moveTask, type TaskMoves } from './task-row.js';

/** The states a row is over in — the crew's own reading, which has no `dropped`: a dropped task is a merged or
 *  failed one whose checkout went (`results.ts`), and the row still wears the state it ended in. */
const OVER: ReadonlySet<string> = new Set(['done', 'merged', 'failed']);

/** An agent's room — your own CLI — is on the board while its CLI is open, closed or at rest: it never ends on its own,
 *  so its row would never be finished enough to leave (the owner, 2026-10-05: "if i exit and click on remove from crew
 *  its not working"). Removing one is saying you are done with it: it is closed for good first, its checkout and
 *  branch kept for `/diff`. A room no longer held here is written ended as it stands. */
const endRoom = async (d: Removing, row: TaskRow): Promise<Result<string, string>> => {
  const closing = d.close?.(row.id, 'removed from the crew') ?? null;
  if (closing !== null) return closing;
  const said = 'removed from the crew';
  const written = moveTask(d, row.id, { state: 'failed', fromStates: ['queued', 'running', 'verifying', 'paused', 'blocked'], summary: said, lastAction: '' }, { type: 'task.failed', message: said });
  return written.ok ? ok(said) : err(written.error.message);
};

type Sweeping = TaskMoves & { readonly store: Pick<Store, 'tasks'> };

/** Gone from the board, and what waits on it with it: a task that stopped and was removed, or that you stopped. A goal
 *  waits on none of these (`goal-block.ts waitedOn`). */
export const outOfCrew = (r: TaskRow): boolean => FAILED_STATES.has(r.state) && (r.dismissedAt > 0 || stoppedBy(r.summary) !== null);

/** The blocked rows still in the crew that wait, through any chain, on one of `gone`. */
const waitingOn = (rows: readonly TaskRow[], gone: ReadonlySet<string>): readonly TaskRow[] => {
  const next = rows.filter((r) => r.state === 'blocked' && r.dismissedAt === 0 && !gone.has(r.id) && idsOf(r.dependsOn).some((id) => gone.has(id)));
  return next.length === 0 ? [] : [...next, ...waitingOn(rows, new Set([...gone, ...next.map((r) => r.id)]))];
};

/** Out of the crew, each said on the bus as one removal is (R29). */
const letGo = (d: TaskMoves, rows: readonly TaskRow[]): readonly string[] =>
  rows.filter((r) => moveTask(d, r.id, { dismissedAt: Date.now() }, { type: 'task.dismissed' }).ok).map((r) => r.id);

/** The blocked rows behind every row that is `gone`, let go. */
const takenWith = (d: Sweeping, gone: (r: TaskRow) => boolean): readonly string[] => {
  const rows = d.store.tasks();
  return rows.ok ? letGo(d, waitingOn(rows.value, new Set(rows.value.filter(gone).map((r) => r.id)))) : [];
};

/** At boot: the rows left waiting on a task removed or stopped before waiters went with it. A second boot finds none. */
export const sweepWaiters = (d: Sweeping): readonly string[] => takenWith(d, outOfCrew);

/** A task its goal just blocked behind `on`: out of the crew with them where one of them is gone from the board. */
export const blockedOut = (d: TaskMoves, row: TaskRow, on: readonly TaskRow[]): void => {
  if (on.some(outOfCrew)) letGo(d, [row]);
};

/** A row its owner is done with, removed or dropped: out of the crew, and what waited on it where it stopped, not where it
 *  finished — those are the answer's words. The row and the owner's mark commit together: the mark is what drops an
 *  accepted goal part on it. */
export const leaveCrew = (d: Sweeping, id: string): Result<string, string> => {
  if ((taskIn(d.store, id)?.dismissedAt ?? 1) > 0) return ok('');
  const written = moveTask(d, id, { dismissedAt: Date.now() }, { type: 'task.dismissed', by: 'owner' });
  if (!written.ok) return err(written.error.message);
  const taken = takenWith(d, (r) => r.id === id && FAILED_STATES.has(r.state));
  return ok(taken.length === 0 ? '' : ` with the ${plural(taken.length, 'task')} waiting for it (${taken.map((t) => `#${t}`).join(', ')})`);
};

type Removing = { readonly store: Store; readonly bus: EventBus; /** A room closed for good (`room-controls.ts`); null where none is held. */ readonly close?: (taskId: string, why: string) => Promise<Result<string, string>> | null };

/** `task.remove`: the row menu's `remove from the crew`, and `^A X` on the selected row. A live worker is refused —
 *  a row you cannot see cannot be stopped, and `/kill` is the stop — an agent's room is closed and leaves, and a row
 *  already out is said, not re-said: one removal is one event. */
export const removeRow = async (d: Removing, id: string): Promise<Result<string, string>> => {
  const row = taskIn(d.store, id);
  if (row === undefined) return err(`no task #${id}`);
  if (row.dismissedAt > 0) return ok(`#${id} is not in the crew — /report ${id} still knows it`);
  if (!OVER.has(row.state)) {
    if (row.room === '') return err(`#${id} is ${row.state} — /kill stops it; a finished row leaves the crew`);
    const ended = await endRoom(d, row);
    if (!ended.ok) return ended;
  }
  const left = leaveCrew(d, id);
  return left.ok ? ok(`#${id} left the crew${left.value} — /report ${id} and /diff ${id} still know it`) : left;
};
