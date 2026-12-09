// The crew, read (the sidebar's and the board's one reading, R7): which workers still have a row, and the one
// word each row wears. Moved out of `cockpit-live.ts` when the board beside the Briefy tab came to read the same
// rows (the owner, 2026-09-24) — two readings of "is this row blocked" is two answers waiting to disagree.
import { CLOSED_ROW, isStartingRow, roomHead, SIGNED_OUT_ROW, taskWord } from '../../core/words.js';
import type { TaskNode, Tree, WorkerNode } from '../tree.js';
import type { FrameInput } from './frame.js';
import type { State } from './cockpit-sidebar.js';

/** A worker's own state, in the sidebar's words. `waiting` is a worker that has asked you something, which is
 *  what herdr means by blocked. **`rotated` is not here on purpose** (P5): the tree wears it on the worker that
 *  was *left behind*, not on its successor — both where a task starts again on another adapter (`tree.ts`
 *  `task.started`) and where a session is rotated (`worker.rotated` marks `e.from`) — so mapping it to `working`
 *  drew a retired worker as a live one. A `rotated` worker has no row at all; `liveWorkers` is what decides that,
 *  and this table is only for the workers that have one. **`failed` is `failed`, not `blocked`** (row 20): a row
 *  that is over has nothing waiting on you, and it stays in the crew now, so the word has to be its own. */
export const WORKER_STATE: Readonly<Record<string, State>> = {
  working: 'working',
  waiting: 'blocked',
  done: 'done',
  failed: 'failed',
};

/** The tree states of a worker that has **stopped** — the ones a stop it was told to make is over. Worker states
 *  only, so no `merged`: that is a thing a *task* is, and `wordFor` reads it off the task. */
const STOPPED: ReadonlySet<string> = new Set(['done', 'failed']);

/** The task's words that outrank its worker's. `merged`: the worker finished `done`, and the task then landed
 *  (row 20). `paused` (the drive's row 3): the worker a restart found is gone, so the tree calls it `done` with the
 *  task, and the task is not done — it waits for a `/resume`; the row that said `working` for ever read the worker
 *  and never the task. `stopped` (T66 row 2): a kill you made is `failed` in the store and a stop on the screen. */
const TASK_WORDS: Readonly<Record<string, State>> = { merged: 'merged', paused: 'paused', stopped: 'stopped', closed: 'closed' };

/** **The crew is one row per task, and a finished row stays until the owner removes it** (P5, then row 20). Two
 *  rows read `working` for task #7 — one per adapter — after the first answered a `no-start` and the second took
 *  the task 434 ms later: the tree had retired the first (`rotated`) and the sidebar drew every worker it had
 *  ever held. A worker leaves the crew for one of two reasons and no others: it was **replaced**, or **the owner
 *  removed its row** (`task.dismissed`, the row menu's `remove from the crew` or `^A X`). P5 also let a row go
 *  once the worker it was told to stop had stopped; the owner read that as the row vanishing after `#73 failed`
 *  (2026-09-16: "it should be there until a user removes it, that's the whole point, since each worker has a
 *  diff"), so a stopped row stays too, wearing `failed`. */
export const liveWorkers = (f: FrameInput): readonly WorkerNode[] =>
  Object.values(f.live.tree.workers).filter((w) => w.state !== 'rotated' && f.live.tree.tasks[w.taskId]?.dismissed !== true);

const workingByWorkers = new WeakMap<Tree['workers'], readonly WorkerNode[]>();
/** Working workers, shared by the header, completion preview and motion targets. A task-only event keeps
 *  the worker table, so board keys and task rows reuse this reading without walking the crew. */
export const workingWorkers = (tree: Tree): readonly WorkerNode[] => {
  let working = workingByWorkers.get(tree.workers);
  if (working === undefined) {
    working = Object.values(tree.workers).filter((w) => w.state === 'working');
    workingByWorkers.set(tree.workers, working);
  }
  return working;
};

/** **A task on its way to its worker** (row 59): queued, its row on a starting step (`core/words.ts`), and kept in
 *  the crew. A kill while it starts makes it `failed`, so it leaves this reading with the kill. */
export const startingTask = (t: TaskNode | undefined): boolean => t?.state === 'queued' && !t.dismissed && isStartingRow(t.lastAction);

/** The tasks starting with no worker of their own in the crew yet: the sidebar stands a row for each from the first
 *  second — the goal's first task had none for the 16 s its spec and boot took (the owner, 2026-10-04: "the workers
 *  are visible after 10 seconds why a delay ?"). A task starting again — a resume — keeps the row it has. */
export const startingTasks = (f: FrameInput): readonly TaskNode[] => {
  const crewed = new Set(liveWorkers(f).map((w) => w.taskId));
  return f.live.tree.order.flatMap((id) => {
    const t = f.live.tree.tasks[id];
    return t !== undefined && startingTask(t) && !crewed.has(id) ? [t] : [];
  });
};

/** A worker's word in the sidebar. **A card pending for its task makes it `blocked`** (§4): a card raised by the
 *  hook does not move the worker's own state — the tree still says `working` while the CLI sits on a question —
 *  so the owner watched a row say `working` with a card up for it. `live.waiting` is the one reading of "which
 *  rows are blocked on you", derived from the open questions, and the sidebar reads exactly that (R7).
 *
 *  **A worker told to stop reads `stopping` until it has stopped**, and that outranks the card: once you have
 *  asked for the thing to go, what it was blocked on is no longer the news. `stopNow` only asks — the worker
 *  stops at its next checkpoint — and the row said `working` across that whole interval before this. */
export const wordFor = (f: FrameInput, w: { readonly taskId: string; readonly state: string }): State => {
  if (f.live.stopping.has(w.taskId) && !STOPPED.has(w.state)) return 'stopping';
  if (startingTask(f.live.tree.tasks[w.taskId])) return 'starting';
  const task = TASK_WORDS[taskWord(f.live.tree.tasks[w.taskId])];
  if (task !== undefined) return task;
  return f.live.waiting.has(w.taskId) ? 'blocked' : (roomState(f.live.tree.tasks[w.taskId]) ?? WORKER_STATE[w.state] ?? 'unknown');
};

/** When a task's row last changed state, as the crew sorts it newest first within its tier: it started, ended,
 *  paused, or its worker moved its head — whichever came last. 0 for a task the tree does not hold. */
export const changedAt = (tree: Tree, taskId: string): number => {
  const t = tree.tasks[taskId];
  return t === undefined ? 0 : Math.max(t.startedAt, t.endedAt ?? 0, t.paused.since ?? 0, t.headAt);
};

/** A room's own head word, in the sidebar's words (`core/words.ts roomHead`): its row stays `running` and its worker
 *  `working` whatever its CLI does, so the row read `working` over a CLI at its prompt and over one that had closed
 *  (the owner's screenshot, 2026-10-01). Working, or any other reading, keeps the worker's word. */
const ROOM_STATE: Readonly<Record<string, State>> = { idle: 'idle', 'needs you': 'blocked', [CLOSED_ROW]: 'closed', [SIGNED_OUT_ROW]: 'blocked' };
export const roomState = (t: { readonly room: boolean; readonly state: string; readonly lastAction: string } | undefined): State | undefined =>
  t?.room === true && t.state === 'running' ? ROOM_STATE[roomHead(t.lastAction)] : undefined;

