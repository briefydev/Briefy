// Whose pause holds work: kept on the row where the pause is asked, so whether Briefy may carry work on by itself is
// read from that record and never out of the sentence a row or an event says.
import { isGoalId } from '../core/goal.js';
import { stoppedByBriefy } from '../core/words.js'; import { err, ok, type Result } from '../core/result.js'; import type { OwnerResume, ResumeRefused } from '../tools/types.js';

/** Who paused it: the user, or the chat on a turn nobody typed. '' where no pause holds it. */
export type HeldBy = '' | 'user' | 'briefy';
/** `heldRevision` counts each write that set or lifted the hold, so pause, resume and pause again is told from one pause;
 *  left out while no write has, as `heldBy` is while nothing holds the row. */
type Holds = { readonly heldBy?: HeldBy; readonly heldRevision?: number };

export const heldIn = (row: Record<string, unknown>): Holds => {
  const by = row['held_by'], count = row['held_revision'], revision = typeof count === 'number' && count > 0 ? { heldRevision: count } : {};
  return by === 'user' || by === 'briefy' ? { heldBy: by, ...revision } : revision;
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

/** v78: the count of the hold's writes on both rows. */
export const HELD_V78: readonly string[] = ["ALTER TABLE tasks ADD COLUMN held_revision INTEGER NOT NULL DEFAULT 0", "ALTER TABLE goals ADD COLUMN held_revision INTEGER NOT NULL DEFAULT 0"];

/** The update's hold: an end takes it away, a patch that names it sets it, anything else keeps it. A patch that names
 *  it counts once, in the same statement (`heldSetArguments`). */
export const HELD_SET = "held_by = CASE WHEN ? IN ('done', 'merged', 'failed', 'dropped') THEN '' ELSE COALESCE(?, held_by) END, held_revision = held_revision + (? IS NOT NULL)";
export const heldSetArguments = (patch: { readonly state?: string; readonly heldBy?: HeldBy }): readonly (string | null)[] => [patch.state ?? null, patch.heldBy ?? null, patch.heldBy ?? null];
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
export type Held = { readonly what: 'stopped'; readonly revision: number; readonly reason: string } | { readonly what: 'paused' } | { readonly what: 'goal paused'; readonly goalId: string };
/** The goal's id where the user paused it, else null. */
const heldGoal = (store: Rows, goalId: string | null | undefined): string | null => (goalId !== null && goalId !== undefined && found(store.goal(goalId))?.heldBy === 'user' ? goalId : null);
export const heldByUser = (store: Rows, id: string): Held | null => {
  if (isGoalId(id)) return heldGoal(store, id) === null ? null : { what: 'paused' };
  const row = found(store.task(id));
  if (row === null) return null;
  if ((row.stopReason ?? '') !== '') return { what: 'stopped', revision: row.stopRevision ?? 0, reason: row.stopReason ?? '' };
  if (row.heldBy === 'user') return { what: 'paused' };
  const goalId = heldGoal(store, row.goalId);
  return goalId === null ? null : { what: 'goal paused', goalId };
};
/** What holds the work, said to whoever asked to carry it on: a stop Briefy made is said as Briefy's. */
export const heldSaid = (held: Held, id: string): string => {
  if (held.what === 'goal paused') return `#${id} is a task of ${held.goalId}, which the user paused; /resume ${held.goalId} carries it on`;
  return `${isGoalId(id) ? id : `#${id}`} was ${held.what === 'stopped' && stoppedByBriefy(held.reason) ? held.reason : `${held.what} by the user`}; /resume ${id} carries it on`;
};

/** Whether this resume is the user's for what holds the task: their typed line lifts their pause, and a task of a goal
 *  they hold passes to the gate, which keeps it waiting on the goal. */
const theirs = (held: Held | null, ownerResume?: OwnerResume): boolean => held === null || ownerResume === true || (held.what === 'goal paused' && ownerResume !== undefined) || (held.what === 'paused' && ownerResume === 'hold');
/** What this resume may not lift: the card's yes lifts only the stop and pause it asked about, and a held goal's task
 *  waits on the goal. A refusal the user may answer on a card says what it would lift. Null where it goes on. */
export const refusedResume = (store: Rows, row: Row & { readonly id: string }, ownerResume?: OwnerResume): string | ResumeRefused | null => {
  const held = heldByUser(store, row.id), revision = { stop: row.stopRevision ?? 0, hold: row.heldRevision ?? 0 };
  if (held === null || theirs(held, ownerResume)) return null;
  if (held.what === 'goal paused') return heldSaid(held, row.id);
  if (typeof ownerResume !== 'object') return { act: 'resume', id: row.id, revision, said: heldSaid(held, row.id) };
  return ownerResume.stop === revision.stop && ownerResume.hold === revision.hold ? null : `#${row.id} was paused or stopped again since that card; /resume ${row.id} carries it on`;
};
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

/** The stop generation a resume is about to clear on this row, or none where it holds no stop. */
export const stopToClear = (row: { readonly stopReason?: string | undefined; readonly stopRevision?: number | undefined }): number | undefined =>
  (row.stopReason ?? '') === '' ? undefined : (row.stopRevision ?? 0);
/** Whether the row stands as the resume that cleared stop generation `cleared` left it: the next generation, no stop since. */
export const clearedBy = (row: { readonly stopReason?: string | undefined; readonly stopRevision?: number | undefined }, cleared: number | undefined): boolean =>
  cleared !== undefined && (row.stopRevision ?? 0) === cleared + 1 && (row.stopReason ?? '') === '';
/** The same, and still queued: that resume's move is the one move, and nothing since took the row out of the queue. */
export const queuedByClear = (row: { readonly state: string; readonly stopReason?: string | undefined; readonly stopRevision?: number | undefined } | undefined, cleared: number | undefined): boolean =>
  row !== undefined && clearedBy(row, cleared) && row.state === 'queued';
