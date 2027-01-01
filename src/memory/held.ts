// Whose pause holds work: kept on the row where the pause is asked, so whether Briefy may carry work on by itself is
// read from that record and never out of the sentence a row or an event says.
import { isGoalId } from '../core/goal.js';
import { err, ok, type Result } from '../core/result.js';

/** Who paused it: the user, or the chat on a turn nobody typed. '' where no pause holds it. */
export type HeldBy = '' | 'user' | 'briefy';
type Holds = { readonly heldBy?: HeldBy };

export const heldIn = (row: Record<string, unknown>): Holds => {
  const by = row['held_by'];
  return by === 'user' || by === 'briefy' ? { heldBy: by } : {};
};

/** v77: the column on both rows. Rows from before it are read once, by the exact words the pause wrote then, frozen
 *  here so that no later change to those words changes what a migration marked. A retired token pause is the user's:
 *  it was about spending, and it promised to wait on their word. An agent's terminal is never held (`pausedByUser`). */
export const HELD_V77: readonly string[] = [
  "ALTER TABLE tasks ADD COLUMN held_by TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE goals ADD COLUMN held_by TEXT NOT NULL DEFAULT ''",
  "UPDATE tasks SET held_by = 'user' WHERE state = 'paused' AND room = '' AND summary IN ('paused by you; /resume to continue', 'paused by you; ask for the work again: it is filed as a new task', 'paused by you; only your own new request continues it')",
  "UPDATE goals SET held_by = 'user' WHERE state = 'awaiting' AND (summary GLOB 'paused by you*' OR summary GLOB 'paused at its token pause: *')",
];

/** The update's hold: an end takes it away, a patch that names it sets it, anything else keeps it. */
export const HELD_SET = "held_by = CASE WHEN ? IN ('done', 'merged', 'failed', 'dropped') THEN '' ELSE COALESCE(?, held_by) END";
/** A row the user paused goes back to work only in a write that lifts the hold: the user's own resume. */
export const TASK_HELD_WHERE = "AND NOT (held_by = 'user' AND state = 'paused' AND COALESCE(?, '') = 'queued' AND ? IS NULL)";
export const GOAL_HELD_WHERE = "AND NOT (held_by = 'user' AND state = 'awaiting' AND COALESCE(?, '') = 'running' AND ? IS NULL)";
/** A goal the user holds keeps the user's words while it waits: what Briefy says of it then (a failed advance, a park,
 *  a task it waits on) would read as the goal's reason and could be taken for one Briefy may lift. */
export const GOAL_HELD_SUMMARY = "summary = CASE WHEN held_by = 'user' AND state = 'awaiting' AND COALESCE(?, 'awaiting') = 'awaiting' AND ? IS NULL THEN summary ELSE COALESCE(?, summary) END";
export const heldArguments = (patch: { readonly state?: string; readonly heldBy?: HeldBy }): readonly (string | null)[] => [patch.state ?? null, patch.heldBy ?? null];

/** A write the hold refused: no storage failure, so said as the hold and never as a lost write. */
export class HeldRefused extends Error {}
/** Why an update found no row to change, where it was the hold that refused it. */
export const heldRefusal = (id: string, before: (Holds & { readonly state: string }) | null, patch: { readonly state?: string; readonly heldBy?: HeldBy }): void => {
  if (before?.heldBy !== 'user' || patch.heldBy !== undefined || patch.state !== (isGoalId(id) ? 'running' : 'queued')) return;
  if (before.state === (isGoalId(id) ? 'awaiting' : 'paused')) throw new HeldRefused(`${isGoalId(id) ? id : `task #${id}`} is paused by you; only your /resume ${id} carries it on`);
};

type Row = Holds & { readonly state: string; readonly room?: string; readonly goalId?: string | null; readonly stopReason?: string; readonly stopRevision?: number };
type Rows = { readonly task: (id: string) => Result<Row | null, Error>; readonly goal: (id: string) => Result<Row | null, Error> };
const found = (read: Result<Row | null, Error>): Row | null => (read.ok ? read.value : null);

/** **Work only the user carries on**: a task they stopped, one they paused, a goal they paused, or a task of that goal. */
export type Held = { readonly what: 'stopped'; readonly revision: number } | { readonly what: 'paused' } | { readonly what: 'goal paused'; readonly goalId: string };
/** The goal's id where the user paused it, else null. */
const heldGoal = (store: Rows, goalId: string | null | undefined): string | null => (goalId !== null && goalId !== undefined && found(store.goal(goalId))?.heldBy === 'user' ? goalId : null);
export const heldByUser = (store: Rows, id: string): Held | null => {
  if (isGoalId(id)) return heldGoal(store, id) === null ? null : { what: 'paused' };
  const row = found(store.task(id));
  if (row === null) return null;
  if ((row.stopReason ?? '') !== '') return { what: 'stopped', revision: row.stopRevision ?? 0 };
  if (row.heldBy === 'user') return { what: 'paused' };
  const goalId = heldGoal(store, row.goalId);
  return goalId === null ? null : { what: 'goal paused', goalId };
};
export const heldSaid = (held: Held, id: string): string =>
  held.what === 'goal paused' ? `#${id} is a task of ${held.goalId}, which the user paused; /resume ${held.goalId} carries it on` : `${isGoalId(id) ? id : `#${id}`} was ${held.what} by the user; /resume ${id} carries it on`;

const UNFINISHED = new Set(['queued', 'running', 'verifying', 'paused', 'blocked']);
type Pauses = { readonly task: (id: string) => Result<Row | null, Error>; readonly updateTask: (id: string, patch: { readonly heldBy: HeldBy }) => Result<void, Error> };
const onRowSaid = (id: string, moved: Result<unknown, Error>): Result<string, string> => (moved.ok ? ok(`task #${id} stays paused until you /resume ${id}`) : err(moved.error.message));
/** The user's pause is theirs from the moment they ask it, not when it lands. A row no worker is on (one Briefy paused,
 *  one waiting behind another) is said, told and held in one move, `onRow`: its words and its wait are the user's.
 *  An agent's terminal keeps the pause it has: the user takes it up by opening, telling or switching it, never by a
 *  /resume, so a hold on it would outlive the pause. */
export const pausedByUser = (store: Pauses, id: string, doors: { readonly pause: () => Result<string, string>; readonly onRow: () => Result<unknown, Error> }): Result<string, string> => {
  const row = found(store.task(id));
  if (row === null || (row.room ?? '') !== '') return doors.pause();
  if (row.state === 'paused' || row.state === 'blocked') return onRowSaid(id, doors.onRow());
  const paused = doors.pause();
  if (!paused.ok || !UNFINISHED.has(row.state)) return paused;
  const kept = store.updateTask(id, { heldBy: 'user' });
  return kept.ok ? paused : err(`${paused.value}, but Briefy could not keep it as your pause: ${kept.error.message}`);
};
