// A board row as the tree reads it (R16): what a client draws of a task the moment it attaches, before any event —
// its state and clock, why it waits, whether its worker is held, what its room's head word says and what its CLI last
// said it has left. Out of `tree.ts` at the 300-line rule (R6): the
// reducer there folds the daemon's events, and these read the row the daemon persisted, which those events then move.
import { isReviewMissing } from '../harness/reviewed.js';
import { CLOSED_ROW, isStartingRow, PARKED_ROW, RESUMING_ROW, roomHead, SIGNED_OUT_ROW } from '../core/words.js';
import type { Meter } from '../core/meter.js';
import type { BoardRow } from '../core/rpc.js';
import type { Stamped } from '../core/events.js';
import { standingRow } from '../harness/severity.js';
import type { TaskNode, Tree, WorkerNode } from './tree.js';
import { Map as PersistentMap } from 'immutable';
import { factsOf } from '../core/board-row.js';

const TASK_CHANGE_LIMIT = 64;
const TASK_TABLE = Symbol('task table');
const INDEX_LIMIT = 0xffff_ffff;
type StoredTasks = { readonly values: PersistentMap<string, TaskNode>; readonly keys: readonly string[] };
type TaskTable = Tree['tasks'] & { readonly [TASK_TABLE]?: StoredTasks };
const propertyIndex = (key: string): number => {
  const index = Number(key);
  return Number.isInteger(index) && index >= 0 && index < INDEX_LIMIT && String(index) === key ? index : Infinity;
};
const insertedKey = (keys: readonly string[], key: string): readonly string[] => {
  const index = propertyIndex(key);
  const at = keys.findIndex((k) => propertyIndex(k) > index);
  return at < 0 ? [...keys, key] : [...keys.slice(0, at), key, ...keys.slice(at)];
};
/** A persistent map behind the existing record interface: reads, enumeration, spread and numeric-key order
 *  keep their meaning. Its private symbol also passes through transparent observation proxies. */
const storedTable = (part: StoredTasks): Tree['tasks'] => new Proxy({}, {
  get: (target, key, receiver): unknown => {
    if (key === TASK_TABLE) return part;
    return (typeof key === 'string' ? part.values.get(key) : undefined) ?? Reflect.get(target, key, receiver);
  },
  has: (target, key) => typeof key === 'string' && part.values.has(key) || Reflect.has(target, key),
  ownKeys: () => part.keys,
  getOwnPropertyDescriptor: (target, key) => {
    const value = typeof key === 'string' ? part.values.get(key) : undefined;
    return value === undefined ? Reflect.getOwnPropertyDescriptor(target, key) : { value, enumerable: true, configurable: true, writable: false };
  },
  set: () => false,
  defineProperty: () => false,
  deleteProperty: () => false,
});
const storedTasks = (tasks: TaskTable): StoredTasks =>
  tasks[TASK_TABLE] ?? { values: PersistentMap<string, TaskNode>(tasks), keys: Object.keys(tasks) };

/** Restore in one pass, then share unchanged trie branches on every task replacement. */
export const taskTable = (tasks: Tree['tasks']): Tree['tasks'] => storedTable(storedTasks(tasks));

const taskEdits = new WeakMap<Tree['tasks'], { readonly before: WeakRef<Tree['tasks']>; readonly taskId: string }>();
/** Keep the table's record shape and immutable snapshots. The predecessor is weak: the newest tree must
 *  not retain every historical table just so a selector can avoid a walk. */
export const replaceTask = (before: Tree['tasks'], taskId: string, task: TaskNode): Tree['tasks'] => {
  const part = storedTasks(before);
  const after = storedTable({ values: part.values.set(taskId, task), keys: part.values.has(taskId) ? part.keys : insertedKey(part.keys, taskId) });
  taskEdits.set(after, { before: new WeakRef(before), taskId });
  return after;
};

/** Known changes between two task tables, bounded even when a reader slept through a long batch. An
 *  unknown or collected predecessor asks the existing selector for its full reading instead. */
export const taskChanges = (before: Tree['tasks'], after: Tree['tasks']): readonly string[] | null => {
  const ids = new Set<string>();
  let next = after;
  for (let steps = 0; steps < TASK_CHANGE_LIMIT; steps += 1) {
    if (next === before) return [...ids];
    const edit = taskEdits.get(next);
    const parent = edit?.before.deref();
    if (edit === undefined || parent === undefined) return null;
    ids.add(edit.taskId);
    next = parent;
  }
  return next === before ? [...ids] : null;
};

const HASH_CHARS = 6;
/** What was injected, as a row says it: the short rules and card hashes, read off `task.started` and off the board. */
export const loadedOf = (rulesHash: string, cardHash: string): string => (rulesHash === '' ? '' : `rules ${rulesHash.slice(0, HASH_CHARS)} · card ${cardHash.slice(0, HASH_CHARS)}`);

/** **A blocked row is paused**: the daemon says a dependent behind a stop `task.paused` (`goal-block.ts`). Read as
 *  `queued` — a row that moves — it would keep the clock of a client holding one at eight frames a second forever:
 *  measured on five dismissed blocked rows, 8.5% of a core in an idle client and 4.2% in the daemon answering it. */
const stateOf = (state: string): TaskNode['state'] => {
  if (state === 'running' || state === 'verifying') return 'running';
  if (state === 'done' || state === 'failed' || state === 'merged' || state === 'paused') return state;
  if (state === 'blocked') return 'paused';
  return 'queued';
};

/** A task's daemon state (`row`), what a picker asks (`core/task-takes.ts`), and the state it is drawn as (`state`),
 *  which folds it (`stateOf`). Set together by `rowState` alone, so neither is ever said without the other. Verifying
 *  is said by its event, a block by `task.paused`'s `blocked`; only a drop comes from the board alone. */
type TaskState = 'queued' | 'running' | 'paused' | 'done' | 'merged' | 'failed';
export type RowState = { readonly row: string; readonly state: TaskState };
export const rowState = (row: string): RowState => ({ row, state: stateOf(row) });

const DRIFT_NAMED = 8;

/** What one daemon row says that the tree does not, or '' where they agree. */
const rowDrift = (t: TaskNode | undefined, r: BoardRow): string => {
  if (t === undefined) return `task ${r.id}: missing here (${r.state} on the daemon)`;
  if (stateOf(r.state) !== t.state) return `task ${r.id}: ${t.state} here, ${r.state} on the daemon`;
  const gone = r.dismissedAt > 0;
  if (t.dismissed === gone) return '';
  return gone ? `task ${r.id}: removed on the daemon, not here` : `task ${r.id}: removed here, not on the daemon`;
};

/** **The tree set against the daemon's board**, or a client can draw a task working long after the daemon has merged
 *  it, and miss tasks the daemon runs. What differs, row by row and then the tree's own tasks the board has not, the
 *  first few named and the rest counted; '' where they agree. The board's words are read as `taskPatch` reads them, so
 *  a row restored is never drift. */
export const boardDrift = (tasks: Readonly<Record<string, TaskNode>>, rows: readonly BoardRow[]): string => {
  const onBoard = new Set(rows.map((r) => r.id));
  const parts = [...rows.map((r) => rowDrift(tasks[r.id], r)), ...Object.keys(tasks).filter((id) => !onBoard.has(id)).map((id) => `task ${id}: here, not on the daemon's board`)].filter((p) => p !== '');
  const rest = parts.length - DRIFT_NAMED;
  return [...parts.slice(0, DRIFT_NAMED), ...(rest > 0 ? [`and ${String(rest)} more`] : [])].join(' · ');
};

/** The states whose clock has stopped, so the board seeds an `endedAt` and the elapsed stands still. **A paused
 *  row is one of them** (the drive's row 3): the event path freezes it at the pause (`ended`, `endedAt: e.at`),
 *  and without this the board path left it null — so the client that replayed the pause showed the span the work
 *  really ran, and a client that only read the board counted on past it for ever, on the same row. The pause is
 *  not an ending, but its clock has stopped all the same, and `/resume` starts a new one. */
export const ENDED: ReadonlySet<string> = new Set(['done', 'failed', 'merged', 'paused']);

/** The stage off the board's own word: `verifying` is the gate running (its checks unnamed on the row), `running`
 *  the worker. A review under way is not on the row; the next `review.priced` a client sees names it. */
const stageOf = (state: string): TaskNode['stage'] => (state === 'verifying' ? 'verify' : state === 'running' ? 'worker' : '');

/** Why a row waits, as the board seeds it. **A paused row's reason is its summary** — the rule a failed row's
 *  already follows (`live.ts whyOf`) — because the pause is written there and the last action under it is the
 *  last thing a worker that is gone happened to be doing. A client that only read the board drew that stale
 *  call as if it were still happening (the drive's row 3); the replayed `task.paused` writes the same sentence
 *  into both fields, so the two paths say one thing. */
const whyRestored = (r: BoardRow): string => (r.state === 'paused' ? r.summary : r.lastAction);

/** The clock a restored row runs from: its filing — or, on a row that is starting, the last step written on it, which
 *  is as near as the board comes to the step that began it (row 59: the event path starts it at the first step). */
const clockFrom = (r: BoardRow): number => (stateOf(r.state) === 'queued' && isStartingRow(r.lastAction) ? r.updatedAt : r.at);

export const taskPatch = (r: BoardRow): Partial<TaskNode> => ({
  ...factsOf(r),
  brief: r.brief,
  lastAction: whyRestored(r),
  wait: r.wait, tab: r.tab,
  ...rowState(r.state),
  summary: r.summary,
  report: r.report,
  startedAt: clockFrom(r),
  endedAt: ENDED.has(stateOf(r.state)) ? r.updatedAt : null,
  workers: r.workerId === null ? [] : [r.workerId],
  loaded: loadedOf(r.rulesHash, r.cardHash),
  goal: r.goalId ?? '',
  branch: r.branch ?? '',
  landsOn: r.landsOn ?? '',
  reviewOf: r.reviewOf ?? null, ...(r.origin === undefined ? {} : { origin: r.origin }),
  mode: r.mode,
  dismissed: r.dismissedAt > 0,
  // A review still out on the board's own word is the stage `review.priced` set on the live path: a client that opened
  // mid-review offered the merge the review had not yet let through (the first-time walk, 2026-11-28).
  stage: r.reviewing === true ? 'review' : stageOf(r.state), inHand: r.inHand === true,
  checks: [],
  costUsd: r.costUsd, listUsd: r.listUsd,
  room: r.room !== '',
  name: r.name,
  // The daemon keeps no time for a head word: the row's last write is the nearest it has (task row 80).
  headAt: r.updatedAt,
});

/** **A row as it changes, on a tree that holds it** (scale step 6b): what the minute's check compared — its state, whether
 *  it left the crew — and what only the row carries, never what the events drew finer: the clock it started on, its
 *  checks, its review, its last action. A task the tree has not seen is restored whole, as on connect
 *  (`tree.ts restoreRow`). **Each end the row moves it to ends its stage** (walk 8): a goal's task is merged on its row
 *  alone, and its card kept `review` after the merge, since only its first end cleared it. */
export const livePatch = (was: TaskNode, r: BoardRow): Partial<TaskNode> => {
  const state = stateOf(r.state);
  const ends = ENDED.has(state) && state !== was.state;
  return {
    // A known full brief is kept: the board's wire title is deliberately bounded.
    brief: was.brief === '' ? r.brief : was.brief,
    state, inHand: r.inHand === true, dismissed: r.dismissedAt > 0, summary: r.summary, name: r.name, costUsd: r.costUsd, listUsd: r.listUsd,
    // A full row replaces its facts too: omission is unknown, not the previous head's counts.
    change: r.change, review: r.review, plan: r.plan, mergedAt: r.mergedAt, goalLandedAt: r.goalLandedAt, unchanged: r.unchanged, tokensSpent: r.tokensSpent,
    branch: r.branch ?? was.branch, landsOn: r.landsOn ?? was.landsOn,
    ...kindOfRow(was, r),
    ...(sameWait(was, r) ? { lastAction: r.lastAction } : {}),
    ...(sameHead(was, r.lastAction) ? {} : { wait: undefined }),
    ...(ends ? { endedAt: was.endedAt ?? r.updatedAt, stage: '' } : {}),
  };
};

const sameHead = (was: Pick<TaskNode, 'lastAction'>, line: string): boolean => roomHead(line) === roomHead(was.lastAction);

/** **The wait an alert opens on a row**, or none: one read back from the store that the row has moved on from since is over. */
export const openWait = (was: TaskNode, e: Extract<Stamped, { type: 'task.alert' }>): TaskNode['wait'] => (e.at >= was.headAt || sameHead(was, e.detail) ? e.wait : undefined);

/** What ends an open wait: the task's next step, or anything its worker does. A meter, a mark or a card leaves it open. */
const ENDS_WAIT: ReadonlySet<string> = new Set([
  'task.started', 'task.resumed', 'task.paused', 'task.done', 'task.failed', 'task.merged', 'task.verifying', 'task.verified',
  'worker.text', 'worker.delta', 'worker.thinking', 'worker.calling', 'worker.progress', 'worker.tool', 'worker.result', 'worker.usage', 'worker.image',
]);
/** The tree with the wait `e` ends closed. */
export const waitOver = (t: Tree, e: Stamped): Tree => {
  const task = ENDS_WAIT.has(e.type) && 'taskId' in e && typeof e.taskId === 'string' ? t.tasks[e.taskId] : undefined;
  return task?.wait === undefined ? t : { ...t, tasks: replaceTask(t.tasks, task.taskId, { ...task, wait: undefined }) };
};

/** A running row's wait said again with how long it has lasted (`StreamEvent` `again`), which no event says: the line the
 *  tree holds, moved past its first ` · `. */
const sameWait = (was: TaskNode, r: BoardRow): boolean =>
  was.state === 'running' && r.state === 'running' && !was.room && was.returned?.said !== was.lastAction && sameHead(was, r.lastAction);

/** **What a row is, where its events never said** (the first-time walk, 2026-11-28): a review, a plan or a goal's step
 *  is filed with no compiled line (`compiled: null`), so its events name no mode and no goal — and the board listed every
 *  finished one under needs you (`board-waits.ts landsElsewhere`), eight rows when one goal waited on a merge. What the
 *  events did name stays. */
const kindOfRow = (was: TaskNode, r: BoardRow): Pick<TaskNode, 'mode' | 'goal' | 'reviewOf' | 'origin'> =>
  ({ mode: was.mode === '' ? r.mode : was.mode, goal: was.goal === '' ? r.goalId ?? '' : was.goal, reviewOf: was.reviewOf ?? r.reviewOf ?? null, ...(r.origin === undefined ? {} : { origin: r.origin }) });

/** **A finish from before the merge the row already holds stays merged** (the first-time walk, 2026-11-28): a goal's
 *  tasks are merged on their rows alone, with no `task.merged`, so the tail replayed over the restored board turned six
 *  landed rows back to `done`, and "Done today" said 3 after a reopen where it had said 9. A finish after the merge is
 *  new work on landed code. */
export const doneState = (was: TaskNode | undefined, at: number): 'merged' | 'done' =>
  was?.mergedAt !== undefined && at <= was.mergedAt ? 'merged' : 'done';

/** A running row the runner said is parked or resuming (P15), read by the words it wrote — so a client that attaches
 *  mid-park draws the same row as the one that saw the event. */
export const heldOf = (r: BoardRow): WorkerNode['held'] => {
  if (r.state !== 'running') return '';
  if (r.lastAction === PARKED_ROW) return 'parked';
  return r.lastAction === RESUMING_ROW ? 'resuming' : '';
};

/** A restored worker's line: the check's reading and the first line its last red run said — the failing test it named
 *  (task 188: `test ✗✗✗` alone, and nobody could tell which) — then the row's last action. */
export const toolOf = (r: BoardRow): string => {
  const check = [r.checks, r.excerpt?.split('\n')[0] ?? ''].filter((s) => s !== '').join(' — ');
  return check === '' ? r.lastAction : `${check} · ${r.lastAction}`;
};

/** A room whose terminal is still open: running, or its work done and checked with the room left standing. */
export const openRoom = (t: { readonly room?: boolean; readonly state: string } | undefined): boolean => t?.room === true && (t.state === 'running' || t.state === 'done');

/** A room whose CLI shows its own login screen (sign in on the fly): its head word `not signed in` (`rooms.ts`). */
export const signedOutRoom = (t: { readonly room?: boolean; readonly state: string; readonly lastAction: string } | undefined): boolean => t !== undefined && openRoom(t) && roomHead(t.lastAction) === SIGNED_OUT_ROW;

/** A room whose CLI is open and at rest on its own prompt — your turn: a ^C there is the CLI's own way out. */
export const restingRoom = (t: { readonly room?: boolean; readonly state: string; readonly lastAction: string } | undefined): boolean => t !== undefined && openRoom(t) && roomHead(t.lastAction) === 'idle';

/** A room whose CLI ended and nothing has opened it again: its row still `running`, its head word `closed`. */
export const closedRoom = (t: { readonly room?: boolean; readonly state: string; readonly lastAction: string } | undefined): boolean => t !== undefined && openRoom(t) && roomHead(t.lastAction) === CLOSED_ROW;

/** The count and window a meter gives the gauge (task row 115), each where it says one. */
export const meterGauge = (m: Meter): Partial<Pick<WorkerNode, 'contextTokens' | 'window'>> => (m.context === undefined ? {} : { window: m.context.window, ...(m.context.used === undefined ? {} : { contextTokens: m.context.used }) });

/** What a worker's CLI says it has left, as a patch to its node: the gauge's count and window from it where it said
 *  them, and its clock kept — a cache that cooled or a window that reset is not the worker doing anything. */
export const meterPatch = (w: Pick<WorkerNode, 'lastAt'>, m: Meter): Partial<WorkerNode> => ({ meter: m, ...meterGauge(m), lastAt: w.lastAt });

/** A review that gave no verdict (`harness/reviewed.ts reviewMissing`) ends the row's review stage: no verdict is coming. */
export const unreadPatch = (was: TaskNode | undefined, detail: string): Partial<TaskNode> => (was?.stage === 'review' && isReviewMissing(detail) ? { stage: '' } : {});

/** The review gate as a patch to its row: `review` while it is priced, cleared by the verdict — and a must-fix no fix
 *  task took said on the row at once (S137), never over a room's head word. */
export const reviewPatch = (e: Extract<Stamped, { type: 'review.priced' | 'task.reviewed' | 'task.review-accepted' }>, was: TaskNode | undefined): Partial<TaskNode> => (e.type === 'review.priced' && was?.stage === 'verify' ? {} : {
  stage: e.type === 'review.priced' ? 'review' : '',
  checks: [],
  ...(e.type === 'task.reviewed' ? { ...standingRow({ ...e, room: was?.room === true }), fixedBy: e.fixTaskId } : {}),
  ...(e.type === 'task.review-accepted' ? { lastAction: e.noted ?? `Owner accepted open findings; follow-up tasks ${e.followups}` } : {}),
});

const repatched = (t: Tree, task: TaskNode): Tree => ({ ...t, tasks: replaceTask(t.tasks, task.taskId, task) });

/** **A paused review reads nothing**: the work it was to read is yours until the review goes on (`harness/review-out.ts`). */
export const readerMoved = (t: Tree, e: Stamped): Tree => {
  if (e.type !== 'task.paused' && e.type !== 'task.resumed') return t;
  const reader = t.tasks[e.taskId], of = reader?.mode === 'review' ? t.tasks[reader.reviewOf ?? ''] : undefined;
  return of?.state === 'done' ? repatched(t, { ...of, stage: e.type === 'task.resumed' ? 'review' : '' }) : t;
};

/** What Briefy had in hand is asked afresh after a gap: the rows read then say what it still holds. */
export const handsAsked = (t: Tree): Tree => Object.values(t.tasks).filter((task) => task.inHand).reduce((acc, task) => repatched(acc, { ...task, inHand: false }), t);

/** The places `wip.changed` says: the workers', and the reviews' where the record carries them (older ones do not). */
export const slotsPatch = (t: Pick<Tree, 'reviews'>, e: Extract<Stamped, { type: 'wip.changed' }>): Pick<Tree, 'wip' | 'reviews'> =>
  ({ wip: { taken: e.taken, waiting: e.waiting, limit: e.limit }, reviews: e.reviews ?? t.reviews });
