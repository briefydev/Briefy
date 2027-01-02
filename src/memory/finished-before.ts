// Which finished work a start leaves where it is: done, still to land, and not yet said.
import type { EventBus, Stamped } from '../core/events.js';
import { finishedBefore, finishedBeforeNews } from '../core/words.js';
import { ok, valuesOf } from '../core/result.js';
import { letGoOf } from './removed.js';
import { taskIn, taskRows, type Store, type TaskRow } from './store.js';

/** How far back a row's own events are read for its newest finish, review or closing word. */
const OWN_READ = 50;
/** A review's end: Briefy's part in the row is over once it is its newest word. */
const REVIEW_ENDS: ReadonlySet<string> = new Set(['task.reviewed', 'task.review-accepted', 'task.unreviewed']);
const ENDS = ['task.done', ...REVIEW_ENDS, 'task.alert'];
/** Briefy's own word on why a finished row was not taken (`harness/disposition.ts say`). */
const CLOSING: ReadonlySet<string> = new Set(['no-take', 'shadow-held']);

/** Whether the row's review ended after it last finished, with no must-fix sent back into its session, and Briefy has
 *  said nothing since of why it was not taken: a row said once is not said again. */
const overUnsaid = (store: Pick<Store, 'events'>, id: string): boolean => {
  const newest = valuesOf(store.events(id, OWN_READ, ENDS)).findLast((e: Stamped) => e.type !== 'task.alert' || CLOSING.has(e.kind));
  return newest !== undefined && REVIEW_ENDS.has(newest.type) && !(newest.type === 'task.reviewed' && newest.inSession === true);
};

type Left = {
  readonly repo: string;
  /** Something else takes it up or is on its way for it: a decision, a review, a fix, a PR kept. It reads the board as
   *  `board` holds it, read once for the whole pass. */
  readonly waits: (id: string, board: Board) => boolean;
  /** What `/merge` would meet on the row, in its own words (`harness/land-fix.ts conflictsAhead`); '' where nothing
   *  known stands in the way. One that cannot be read is said as nothing known. */
  readonly ahead: (id: string) => Promise<string>;
  /** Whether the pass still applies when a row's turn to be said comes: full-auto, as the dial is now. */
  readonly on: () => boolean;
};

/** A done task of the repo's own, still to land, whose review is over and unsaid: not a goal's part, which its goal
 *  says, not a review, and not work the user let go. */
const left = (store: Store, o: Left, row: TaskRow, board: Board): boolean =>
  row.state === 'done' && (row.repo ?? '') === o.repo && row.goalId === null && row.reviewOf === null && row.mode !== 'review' &&
  // The row's own facts first, the board's last: a start after the first, with every row said, reads no board for any.
  overUnsaid(store, row.id) && letGoOf(store, row) === null && !o.waits(row.id, board);

type Board = Pick<Store, 'tasks' | 'task'>;
/** The board read once: what a row's wait reads of it costs no second read however many rows the pass asks about. */
const boardOnce = (rows: readonly TaskRow[]): Board => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return { tasks: () => ok(rows), task: (id) => ok(byId.get(id) ?? null) };
};

type Said = { readonly store: Store; readonly bus: Pick<EventBus, 'emit'> };
/** Each such row said once, quietly on its row (`shadow-held`) with what `/merge` would meet, and one line of news for
 *  them all. */
const sayPass = async (d: Said, o: Left): Promise<void> => {
  const rows = taskRows(d.store), board = boardOnce(rows);
  const said: { readonly id: string; readonly met: boolean }[] = [];
  // One row at a time: each asks git for a trial merge, and a long board would start them all at once.
  for (const id of rows.filter((row) => left(d.store, o, row, board)).map((row) => row.id)) {
    const ahead = await o.ahead(id).catch(() => '');
    // Read again after the wait: a row merged, stopped, let go or taken up meanwhile keeps its newer word.
    const row = taskIn(d.store, id);
    if (!o.on() || row === undefined || !left(d.store, o, row, boardOnce(taskRows(d.store)))) continue;
    const line = finishedBefore(id, ahead);
    d.store.updateTask(id, { lastAction: line });
    d.bus.emit({ type: 'task.alert', taskId: id, kind: 'shadow-held', detail: line });
    said.push({ id, met: ahead !== '' });
  }
  if (said.length > 0) d.bus.emit({ type: 'task.alert', taskId: '', kind: 'no-take', detail: finishedBeforeNews(said.map((s) => s.id), said.filter((s) => s.met).length) });
};
/** The pass each store is in: a pass waits on what `/merge` would meet, so one begun meanwhile waits for it and reads its
 *  rows as said, never saying a row twice. */
const passes = new WeakMap<Store, Promise<void>>();
/** One pass at a time per store; it never rejects. */
export const sayFinishedLeft = (d: Said, o: Left): Promise<void> => {
  const next = (passes.get(d.store) ?? Promise.resolve()).then(() => sayPass(d, o)).catch(() => undefined);
  passes.set(d.store, next);
  return next;
};
