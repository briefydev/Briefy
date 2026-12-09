// The fleet as a phone's Live Activity counts it (the owner, 2026-11-24): four numbers, and whether anything is worth
// showing. The rules are the phone's own (`FleetSummary.swift`, `RoomReading.swift` in the phone app), so a push says
// what the open app would. `repos.list`'s counts are not used: they hold rooms and dismissed rows, and no card.
import { stat } from 'node:fs/promises';
import { columnOf, type BoardColumn } from '../core/board.js';
import { pathId } from '../core/same-path.js';
import { roomHead, stoppedBy } from '../core/words.js';
import type { Store } from '../memory/store.js';
import type { TaskRow } from '../memory/store-tasks.js';

export type FleetCounts = { readonly needsYou: number; readonly working: number; readonly ready: number; readonly rooms: number; /** Nothing is worth showing: the activity ends. */ readonly end: boolean };

type CountedRow = Pick<TaskRow, 'id' | 'state' | 'reviewOf' | 'room' | 'lastAction' | 'summary' | 'dismissedAt'>;
type Open = { readonly taskId?: string };

/** What a room says of itself: `asks` and `up` keep the activity on the screen, `rest` is counted beside them alone
 *  (quiet, closed, failed), and null is nothing left to say — merged, or stopped by you. */
type RoomSays = 'asks' | 'up' | 'rest' | null;
/** The readings of an open room that keep the activity up; any other is at rest. */
const UP: ReadonlySet<string> = new Set(['idle', 'starting', 'working']);

/** A row's column by its state alone: a card is counted as a card, never as its task. */
const groupOf = (state: string, o: { readonly review: boolean }): BoardColumn => columnOf(state, { waiting: false, review: o.review });

const roomSays = (row: CountedRow): RoomSays => {
  const group = groupOf(row.state, { review: false });
  if (group === 'done') return null;
  if (group === 'ready') return 'up';
  if (group === 'failed') return stoppedBy(row.summary) === null ? 'rest' : null;
  const head = roomHead(row.lastAction);
  if (head === 'needs you') return 'asks';
  return UP.has(head) ? 'up' : 'rest';
};

/** Every project's rows and every open card, counted. A room whose card is open is counted by its card, once. */
export const fleetOf = (rows: readonly CountedRow[], cards: readonly Open[]): FleetCounts => {
  const shown = rows.filter((r) => r.dismissedAt === 0);
  const work = shown.filter((r) => r.room === '').map((r) => groupOf(r.state, { review: r.reviewOf !== null }));
  const carded = new Set(cards.map((c) => c.taskId));
  const rooms = shown.filter((r) => r.room !== '' && !carded.has(r.id)).map(roomSays).filter((s) => s !== null);
  const working = work.filter((g) => g === 'running').length;
  const ready = work.filter((g) => g === 'ready').length;
  const asks = rooms.filter((s) => s === 'asks').length;
  return { needsYou: cards.length + asks, working, ready, rooms: rooms.length, end: cards.length + working + ready === 0 && rooms.every((s) => s === 'rest') };
};

const onDisk = (folder: string): Promise<boolean> => stat(folder).then(() => true, () => false);

export type FleetDeps = { readonly store: Pick<Store, 'taskCounts' | 'tasksIn'>; /** The projects that left the sidebar. */ readonly archived: () => readonly string[]; /** Every open card, the machine's and each project's, once. */ readonly cards: () => readonly Open[] };

/** The fleet now, over the projects `repos.list` shows; null where the store could not be read. */
export const fleetCounts = async (d: FleetDeps): Promise<FleetCounts | null> => {
  const counted = d.store.taskCounts();
  if (!counted.ok) return null;
  const left = new Set(d.archived().map(pathId));
  const rows: CountedRow[] = [];
  for (const repo of new Set(counted.value.map((c) => c.repo))) {
    if (repo === '' || left.has(pathId(repo)) || !(await onDisk(repo))) continue;
    const read = d.store.tasksIn(repo);
    if (!read.ok) return null;
    rows.push(...read.value.rows);
  }
  return fleetOf(rows, d.cards());
};
