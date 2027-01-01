// The agent tree and board (R16): tasks → workers, each with state, elapsed, tokens, cost. Pure reducer over events.
import { returnedFor, type Returned } from '../core/check-mark.js'; import { KILL } from '../core/budgets.js';
import { joinSaid } from '../core/sentences.js';
import { isStartingRow, pausedLine, roomHead } from '../core/words.js';
import type { Stamped, Unknown } from '../core/events.js';
import { clip } from './markdown.js';
import { specSaid } from './spec-said.js';
import type { Spend } from './paint/units.js';
import type { BoardRow } from '../core/rpc.js';
import { doneState, heldOf, rowState, type RowState, livePatch, loadedOf, meterGauge, meterPatch, openWait, readerMoved, replaceTask, reviewPatch, slotsPatch, taskPatch, taskTable, toolOf, unreadPatch, waitOver } from './tree-board.js';
import { estimateAfter, tokensOf } from './tree-spend.js';
import { usageModel, windowLeft, windowSaid } from './worker-model.js'; import { carried, carriersRestored, type Carrier } from './tree-carrier.js';

type WorkerState = 'working' | 'waiting' | 'rotated' | 'done' | 'failed';
/** **`paused` is its own word** (2026-09-22 drive, row 3). It was folded into `queued` here, on the reading that
 *  a paused row is a queued one that says why — and the *why* was the only place the pause survived, so the bar
 *  said `#4 done`, the sidebar said `working`, and `/resume 4` reached no surface at all. It stays in the
 *  **queued group** on the board (`live.ts BY_STATE`), because that is where work not running belongs; what
 *  changed is that every surface can now say the word and offer the command. */
/** Where a task is in the pipeline (fix 5, gates on screen): the worker on it, the verifier running the repo's
 *  checks, the change being reviewed — or nothing, before it starts and once it is over. The gates were invisible:
 *  no stage on the row, the worker's last call standing for a verify that took a minute. */
type Stage = '' | 'worker' | 'verify' | 'review';

export type WorkerNode = {
  readonly workerId: string;
  readonly adapter: string;
  readonly taskId: string;
  readonly state: WorkerState;
  readonly startedAt: number;
  readonly lastAt: number;
  readonly tokens: { readonly input: number; readonly output: number; readonly cacheRead: number };
  readonly contextTokens: number;
  /** The model's window as its adapter reported it; 0 until known, and again once a switch moves it to another model. */
  readonly window: number;
  /** The last few legs' token spend, oldest first: the shape of what this worker is burning. Kept as raw
   *  counts, because only the drawing knows how many levels its ramp has. */
  readonly burn: readonly number[];
  readonly costUsd: number;
  readonly lastTool: string;
  /** The model the vendor says served the last turn, else the one it was asked for ('' until known); drawn through `worker-model.ts modelOf`. */
  readonly model: string;
  /** Its last answer came back with no model named, so `model` is only what it was asked for. */
  readonly unnamed?: boolean;
  /** The model a live switch asked for until a turn is served on it, while the calls from before it finish; '' or absent otherwise. */
  readonly switching?: string;
  /** The model Briefy assigned it live (`task.started`, a rotation, a live switch); absent on a restored row, whose model is the assignment. */
  readonly assigned?: string;
  /** The effort it runs at, where a switch said one — a room's `/effort` inside its CLI among them (`room-chosen.ts`). */
  readonly effort?: string;
  /** Why this adapter got the task. */
  readonly reason: string;
  /** Briefy's own light worker, not the vendor's client (P16) — what the row's second line says after the
   *  adapter. It rides `task.started`, so a raw adapter that merely won on quota never wears the word. */
  readonly light: boolean;
  /** The tail of what the worker last said — "what I'm doing now" (R16). */
  readonly now: string;
  /** Subagents seen under this worker (tool-use ids → their last tool). */
  readonly subagents: Readonly<Record<string, string>>;
  /** Sub-agents running right now, each a unit of the fleet's ceiling (P15) — what the row's `+2 sub-agents` says. */
  readonly running: number;
  /** Given its process back while it waits on you, or on its way back with the answer (P15); '' otherwise. */
  readonly held: '' | 'parked' | 'resuming';
  /** What its CLI last said it has left — its context, its plan's windows, its cache (task row 115). Absent where it
   *  said nothing: a worker run by the task runner says its tokens on `worker.usage` instead. */
  readonly meter?: BoardRow['meter'];
};

/** The canonical report is fetched separately from the board's metadata. */
export type TaskNode = Readonly<Partial<Pick<BoardRow, 'report' | 'change' | 'review' | 'plan' | 'mergedAt' | 'goalLandedAt' | 'unchanged' | 'tokensSpent' | 'listUsd' | /** Open until the task moves on: `lastAction` is what it waits on (`tree-board.ts openWait`). */ 'wait' | 'tab'>>> & RowState & {
  readonly taskId: string;
  readonly brief: string;
  readonly workers: readonly string[];
  /** `fixedBy`: the fix task its latest review filed, '' where it filed none (`task.reviewed` `fixTaskId`). */
  readonly summary: string; readonly fixedBy?: string; /** Its last merge met a conflict naming paths (`merge.conflicted`), until new work of its is done. */ readonly conflicted?: true | undefined; /** The fixes filed to land its refused merge, and the one still able to (`tree-carrier.ts`). */ readonly fixes?: readonly string[]; readonly carrier?: Carrier | undefined;
  readonly startedAt: number;
  readonly endedAt: number | null;
  /** What was injected, so "which rules did this run with" is one glance (pain 10): short rules/card hashes. */
  readonly loaded: string;
  /** The goal that planned this task ('g1'), empty for a task you typed yourself (A1). */
  readonly goal: string;
  /** Why a row waits, when it does: the plan dial, a slot queue position (AUDIT §2). */
  readonly lastAction: string; /** The verdict that sent it back last: on the row while `lastAction` is still what it said. */ readonly returned?: Returned;
  /** Where finished work waits: the ready row names the branch you /merge (R29). */
  readonly branch: string;
  /** The task this one reviewed, when it is a review: finished, it is not work waiting to be taken. */
  readonly reviewOf: string | null; /** The door it was filed through and what for, as its board row says; absent where none was kept. */ readonly origin?: NonNullable<BoardRow['origin']>;
  /** The mode it was filed in, named by whoever knew it (17.6). `plan` is the one the rail draws differently:
   *  a task that runs and writes nothing wears `▸`, not `●` in the plan ink (31.3). '' until it is known. */
  readonly mode: string;
  /** The clock, held while a human is asked (the addendum A6): `open` cards on the task, when the hold began,
   *  and the milliseconds held so far. A timer that counts on while the worker waits on you is lying. */
  readonly paused: Paused;
  /** The user removed this row from the crew: a finished row stays until then, since each worker has a diff. Only the
   *  crew reads it: the task, its tab, its diff and `/report` know nothing of it. A new worker on the task clears it —
   *  a row that is working is in the crew. */
  readonly dismissed: boolean;
  /** The stage the row names (`live-fact.ts stageOf`), and the checks the verifier is running, by name — empty
   *  outside `verify`. One owner: the ticking row, the crew row and the pane read this. */
  readonly stage: Stage;
  readonly checks: readonly string[];
  /** **What the whole task has cost** (the 2026-09-22 drive, row 6) — every worker of it, not the last one.
   *  It belongs to the task because that is what it is: a task handed to another worker has two workers and one bill, and
   *  every surface that wanted the bill read `lastWorkerOf(...).costUsd`, which is the builder's share alone —
   *  `$0.24` of a task that cost `$1.03`. Seeded from the board row the daemon already sums off the ledger
   *  (`spend.ts spentOnTask`) and carried forward by each `worker.usage`, so a client that watched the task and
   *  one that just connected say the same number. */
  readonly costUsd: number;
  /** The turn under way at list price, where its worker prices requests as it goes (a key worker): drawn `≈` on top
   *  of `costUsd` until the turn's billed usage comes, which sets it back to 0 (step 4, 2026-10-13). */
  readonly estimateUsd: number;
  /** **A room** (rooms P1b, task row 4): your own CLI on its terminal, open through its `/done` and its review — so
   *  its row can be finished work and still a terminal you come back to (`openRoom`). */
  readonly room: boolean;
  /** **Your name for it** (task row 66): what its row, its tab and the board say beside its number; '' while it has none. */
  readonly name: string;
  /** When its head word last changed (task row 80): for a room, since when it has asked you or sat at its prompt — the
   *  board's needs-you rows stand oldest first. 0 before any word was said on it. */
  readonly headAt: number;
  /** **The branch its work lands on** (task row 123, `task.landing`): what its pane, the diff, the board and the merge box
   *  name — `feat/x → main`. '' until the daemon says it, and for a goal's task, which lands with its goal. Beside it,
   *  what `/pr` does with it (`publishes`): `push` where origin is no GitHub, `pr` where it is; absent where not said. */
  readonly landsOn: string; readonly publishes?: 'pr' | 'push' | Unknown; /** The branch on origin that already holds its head, where origin is no GitHub (`lands-on.ts sayPublished`): no push is offered. */ readonly pushed?: string;
  /** **Since when its merge waits in the merge queue** (alert `queued`): Briefy's own work in progress, drawn live (the
   *  alive design, 2026-10-23) until it lands or is sent back; 0 while it waits on nothing there. */
  readonly inQueue: number; /** Finished, and Briefy is deciding on it, reading it or merging it by itself: only its row says so (`core/board-row.ts`). */ readonly inHand: boolean;
};

/** What `^A ,` fills a row's `/rename` line from (task row 66): your name for it, and what was asked of it. */
export const namedOf = (t: TaskNode | undefined): { readonly name: string; readonly brief: string } => ({ name: t?.name ?? '', brief: t?.brief ?? '' });

// The rows' own readings of a room, out at the 300-line rule (R6): every importer still finds them here.
export { closedRoom, openRoom, restingRoom, signedOutRoom } from './tree-board.js';

type Paused = { readonly open: number; readonly since: number | null; readonly ms: number };
const UNPAUSED: Paused = { open: 0, since: null, ms: 0 };

const SENTENCE_END = '. ';
/** A worker's prose arrives in fragments; what it is doing *now* is the last sentence it started, not the last
 *  N characters of everything it has ever said. */
const sentenceOf = (text: string): string => {
  const flat = text.replace(/\s+/gu, ' ');
  const lastStop = flat.replace(/[.!?]\s*$/u, '').lastIndexOf(SENTENCE_END);
  return lastStop < 0 ? flat : flat.slice(lastStop + SENTENCE_END.length);
};

export type Tree = {
  readonly tasks: Readonly<Record<string, TaskNode>>;
  readonly order: readonly string[];
  readonly workers: Readonly<Record<string, WorkerNode>>;
  /** Spend per adapter (tokens in+out, estimated usd) — the quota view. */
  readonly spend: Readonly<Record<string, { readonly tokens: number; readonly costUsd: number }>>;
  /** How many workers are running and waiting across every repo this daemon serves, and the ceiling (§13); `reviews`, the
   *  same for the review places, which no worker's count holds (`core/semaphore.ts Lane`). */
  readonly wip: { readonly taken: number; readonly waiting: number; readonly limit: number }; readonly reviews: Tree['wip'];
  /** Every card still open, by request id, to the worker waiting on it: a decision names only its request. */
  readonly asking: Readonly<Record<string, string>>;
  /** Every question still open, by its id, to the task it holds: an answer names only its question. */
  readonly asked: Readonly<Record<string, string>>;
  /** Board PR feed invalidation: PR alerts, or a task entering done/merged, never ordinary worker speech. */
  readonly prNews: number;
  /** The last alert said of an id the tree holds no row for (`waits`): a task's own, on its row once it is filed. */
  readonly early?: Readonly<Record<string, Extract<Stamped, { type: 'task.alert' }>>>;
};

// The limit starts at the budget, not at zero: before the first `wip.changed` arrives the header would read `slots
// 0/0`, which looks like a machine that cannot run work at all.
export const emptyTree = (): Tree => ({ tasks: {}, order: [], workers: {}, spend: {}, wip: { taken: 0, waiting: 0, limit: KILL.wipLimit }, reviews: { taken: 0, waiting: 0, limit: KILL.wipLimit }, asking: {}, asked: {}, prNews: 0 });

const taskNode = (existing: TaskNode | undefined, taskId: string, patch: Partial<TaskNode>): TaskNode =>
  ({ taskId, brief: '', ...rowState('queued'), workers: [], summary: '', startedAt: 0, endedAt: null, loaded: '', goal: '', lastAction: '', branch: '', reviewOf: null, mode: '', paused: UNPAUSED, dismissed: false, stage: '', checks: [], costUsd: 0, estimateUsd: 0, room: false, name: '', headAt: 0, landsOn: '', inQueue: 0, inHand: false, ...existing, ...patch });

/** **Only the daemon makes a row** (one owner of the board, 2026-12-09): its filing (`task.created`) and its own row
 *  (`task.row`, the board on attach) come through here. Every other event moves a row the tree holds (`withTask`). */
const filed = (t: Tree, taskId: string, patch: Partial<TaskNode>): Tree => {
  const existing = t.tasks[taskId];
  const task = taskNode(existing, taskId, patch);
  const prNews = t.prNews + Number(task.state !== existing?.state && (task.state === 'done' || task.state === 'merged'));
  return carried({ ...t, prNews, tasks: replaceTask(t.tasks, taskId, task), order: existing ? t.order : [...t.order, taskId] }, taskId, filed);
};

/** What an event says of a task, on its row — and on no row where the tree holds none: a row guessed from a start, a
 *  usage or a mark stood `queued` with no clock and nothing closed it (walk 8). The daemon's row brings the task in whole. */
const withTask = (t: Tree, taskId: string, patch: Partial<TaskNode>): Tree => (t.tasks[taskId] === undefined ? t : filed(t, taskId, patch));

const workerNode = (existing: WorkerNode | undefined, workerId: string, patch: Partial<WorkerNode>, at: number): WorkerNode =>
  ({ workerId, adapter: '', taskId: '', state: 'working', startedAt: at, lastAt: at, tokens: { input: 0, output: 0, cacheRead: 0 }, contextTokens: 0, burn: [], costUsd: 0, lastTool: '', window: 0, model: '', reason: '', light: false, now: '', subagents: {}, running: 0, held: '', ...existing, ...patch, ...(patch.lastAt === undefined ? { lastAt: at } : {}) });

const withWorker = (t: Tree, workerId: string, patch: Partial<WorkerNode>, at: number): Tree =>
  ({ ...t, workers: { ...t.workers, [workerId]: workerNode(t.workers[workerId], workerId, patch, at) } });

const addSpend = (t: Tree, adapter: string, tokens: number, costUsd: number): Tree => {
  const prev = t.spend[adapter] ?? { tokens: 0, costUsd: 0 };
  return { ...t, spend: { ...t.spend, [adapter]: { tokens: prev.tokens + tokens, costUsd: prev.costUsd + costUsd } } };
};

const adapterOf = (t: Tree, workerId: string): string => t.workers[workerId]?.adapter ?? workerId.replace(/-\d+$/u, '');

/** One more human asked on the task: the clock holds from the first open card. */
const held = (t: Tree, taskId: string, at: number): Tree => {
  const p = t.tasks[taskId]?.paused;
  return p === undefined ? t : withTask(t, taskId, { paused: { open: p.open + 1, since: p.since ?? at, ms: p.ms } });
};

/** **A clock that starts here holds nothing from before** (task row 107): a spec's questions answered before the task
 *  began were taken off a span that began after them, and a 40-second task read `0m00s`. A card still open counts from
 *  the start. */
const fromStart = (p: Paused | undefined, at: number): Paused => (p === undefined ? UNPAUSED : { open: p.open, since: p.since === null ? null : Math.max(p.since, at), ms: 0 });

/** One card answered: the clock runs again once none is open, and what it held is kept off the span. */
const released = (t: Tree, taskId: string, at: number): Tree => {
  const p = t.tasks[taskId]?.paused;
  if (p === undefined || p.open === 0) return t;
  const open = p.open - 1;
  return withTask(t, taskId, { paused: open > 0 ? { ...p, open } : { open: 0, since: null, ms: p.ms + (p.since === null ? 0 : Math.max(0, at - p.since)) } });
};

type AskEvent = Extract<Stamped, { type: 'question.asked' | 'question.answered' }>;
const ASK_TYPES: ReadonlySet<string> = new Set(['question.asked', 'question.answered']);
const isAskEvent = (e: Stamped): e is AskEvent => ASK_TYPES.has(e.type);

/** A question holds its task's clock the way a permission card does (A6); the answer lets it run. */
const reduceAsk = (t: Tree, e: AskEvent): Tree => {
  if (e.type === 'question.asked') return e.taskId === undefined || e.taskId === '' ? t : { ...held(t, e.taskId, e.at), asked: { ...t.asked, [e.questionId]: e.taskId } };
  const { [e.questionId]: taskId, ...asked } = t.asked;
  return taskId === undefined ? t : { ...released(t, taskId, e.at), asked };
};

type TaskEvent = Extract<Stamped, { type: 'task.created' | 'task.started' | 'task.done' | 'task.failed' | 'task.paused' | 'task.resumed' | 'task.merged' | 'task.alert' | 'task.dismissed' | 'task.renamed' | 'task.landing' }>;
type WorkerEvent = Extract<Stamped, { type: 'worker.text' | 'worker.tool' | 'worker.usage' | 'worker.rotated' | 'worker.retargeted' | 'worker.meter' | 'worker.screen' | 'permission.request' | 'permission.decision' }>;
type HeldEvent = Extract<Stamped, { type: 'worker.parked' | 'worker.resuming' | 'worker.subagents' | 'worker.ended' }>;
const TASK_TYPES: ReadonlySet<string> = new Set(['task.created', 'task.started', 'task.done', 'task.failed', 'task.paused', 'task.resumed', 'task.merged', 'task.alert', 'task.dismissed', 'task.renamed', 'task.landing']);
const WORKER_TYPES: ReadonlySet<string> = new Set(['worker.text', 'worker.tool', 'worker.usage', 'worker.rotated', 'worker.retargeted', 'worker.meter', 'worker.screen', 'permission.request', 'permission.decision']);
const HELD_TYPES: ReadonlySet<string> = new Set(['worker.parked', 'worker.resuming', 'worker.subagents', 'worker.ended']);
const NOW_CHARS = 60;
/** How `clip` ends a text it cut (`markdown.ts`). */
const CUT = '…';
/** The mode it was filed in or its line compiled to, when the event carried one: exact optional types want an absent key. */
const modeOf = (e: Extract<Stamped, { type: 'task.created' }>): { readonly mode?: string } => { const mode = e.compiled?.mode ?? e.mode; return mode === undefined ? {} : { mode }; };

const isTaskEvent = (e: Stamped): e is TaskEvent => TASK_TYPES.has(e.type);
const isWorkerEvent = (e: Stamped): e is WorkerEvent => WORKER_TYPES.has(e.type);
const isHeldEvent = (e: Stamped): e is HeldEvent => HELD_TYPES.has(e.type);

/** What a worker holds that costs nothing to look at: a process given back while it waits on you, and the
 *  sub-agents it has running. A parked worker comes back as the same worker id, so its row stays one row and only
 *  these words move; the next thing it does clears `held`. **A side worker that gave its process back for good**
 *  (`worker.ended`) is retired the way a task's end retires one: a working or waiting worker leaves the crew, and a
 *  finished one, or one this client never saw, stays as it was. */
const reduceHeld = (t: Tree, e: HeldEvent): Tree => {
  if (e.type === 'worker.ended') return t.workers[e.workerId]?.state === 'working' || t.workers[e.workerId]?.state === 'waiting' ? withWorker(t, e.workerId, { state: 'rotated', held: '', running: 0 }, e.at) : t;
  return withWorker(t, e.workerId, e.type === 'worker.subagents' ? { running: e.running } : e.type === 'worker.parked' ? { held: 'parked', running: 0 } : { held: 'resuming' }, e.at);
};

/** A task that finished, either way, and its worker with it: a failed task's worker kept drawing as `working`
 *  in the live block until this (E66). */
/** Every worker of the task still drawn as working — the one that finished it and any earlier one that never
 *  said it stopped — takes the task's end. A codex session that could not start and was replaced would otherwise stay
 *  `working` at 0% in the live block after the task is done. **So does every worker that carries the task's id and
 *  never had a task start** — a film's or a side worker's, which a card made: a deny moves it back to `working` and
 *  nothing else ends it, so the bar would read `●19 working` while 2 tasks run. One still waiting on a
 *  card ends too, or that card's late answer would make it working again. */
const stillWorking = (t: Tree, taskId: string, except: string): readonly string[] => {
  const carried = Object.values(t.workers).filter((w) => w.taskId === taskId).map((w) => w.workerId);
  return [...new Set([...(t.tasks[taskId]?.workers ?? []), ...carried])].filter((id) => id !== except && (t.workers[id]?.state === 'working' || t.workers[id]?.state === 'waiting'));
};

/** Every worker the task had before `workerId` took it, **whatever state it stopped in**. A task that starts again
 *  was replaced, and a killed worker left `failed` is replaced too: only the ask kept it out of the crew, and
 *  `/resume` ends the ask, so the soak drew it `blocked` beside the worker that took the task (§25.97 row 6, P5). */
const before = (t: Tree, taskId: string, workerId: string): readonly string[] => (t.tasks[taskId]?.workers ?? []).filter((id) => id !== workerId && t.workers[id]?.state !== 'rotated');

/** What the row says under a pause: who asked, and the one command that carries on (row 8). */
const pausedSummary = (e: Extract<TaskEvent, { type: 'task.paused' }>): string => pausedLine(e.why, e.lift);

const ended = (t: Tree, e: Extract<TaskEvent, { type: 'task.done' | 'task.failed' | 'task.paused' }>): Tree => {
  const last = e.type === 'task.done' ? e.workerId : (t.tasks[e.taskId]?.workers.at(-1) ?? '');
  // A paused row wears its own word, and the board's own `paused` restores as the same one (`stateOf`), so the
  // client that replayed the event and the one that only read the board say the same thing. Its worker is done
  // with it, not failed by it.
  // A finish from before the merge the row already holds stays merged (`tree-board.ts doneState`).
  const task = e.type === 'task.done' ? withTask(t, e.taskId, { ...rowState(doneState(t.tasks[e.taskId], e.at)), summary: e.summary, endedAt: e.at, branch: e.branch, reviewOf: e.reviewOf, lastAction: '', conflicted: undefined, stage: '', checks: [] }) : e.type === 'task.paused' ? withTask(t, e.taskId, { ...rowState(e.blocked === true ? 'blocked' : 'paused'), summary: pausedSummary(e), endedAt: e.at, lastAction: pausedSummary(e), stage: '', checks: [] }) : withTask(t, e.taskId, { ...rowState('failed'), summary: e.message, endedAt: e.at, lastAction: '', stage: '', checks: [] });
  const state = e.type === 'task.failed' ? 'failed' : 'done';
  // Whatever it was holding is over with the task: a `resuming` left on a failed row read as a live one (R20 review).
  const closed = last === '' ? task : withWorker(task, last, { state, held: '', running: 0 }, e.at);
  return stillWorking(closed, e.taskId, last).reduce((acc, id) => withWorker(acc, id, { state: 'rotated' }, e.at), closed);
};

/** A worker took the task. Why it waited is over — a no-start's reason on a task that then started elsewhere is a
 *  stale fact on the row — and a row you had removed from the crew is back in it: a worker is on it again (row 20).
 *  A task that starts again started somewhere else: whatever was on it before is replaced, not still in the crew.
 *  **Its clock runs from here** (row 41): the end of its last run is over too — kept, a room at work again after its
 *  `/done` read 0m00s for as long as it ran, its span taken from this start to that old end. */
const started = (t: Tree, e: Extract<TaskEvent, { type: 'task.started' }>): Tree => {
  // One worker id once: a room at work again after its `/done` is the same terminal starting over (rooms P1b).
  const task = withTask(t, e.taskId, { ...rowState('running'), report: null, workers: [...new Set([...(t.tasks[e.taskId]?.workers ?? []), e.workerId])], room: e.room === true || t.tasks[e.taskId]?.room === true, startedAt: e.at, paused: fromStart(t.tasks[e.taskId]?.paused, e.at), endedAt: null, loaded: loadedOf(e.rulesHash, e.cardHash), lastAction: '', dismissed: false, stage: 'worker', checks: [] });
  const replaced = before(task, e.taskId, e.workerId).reduce((acc, id) => withWorker(acc, id, { state: 'rotated' }, e.at), task);
  return withWorker(replaced, e.workerId, { adapter: e.adapter, taskId: e.taskId, state: 'working', reason: e.reason, light: e.light, unnamed: false, ...(e.model === undefined || e.model === null || e.model === '' ? {} : { model: e.model, assigned: e.model }) }, e.at);
};

/** A row's wait, said on it. An alert's reason belongs on the row (§13, the parked rows) — but the boot's alert carries
 *  no task (taskId ''), and a row invented for it would be a second defect. A resume taken is work about to start
 *  again from that moment (row 41): queued, as its board row says it, its stop over and its clock running, with
 *  nothing said on it yet — a client already open drew it paused, `resume` on it, until a worker took it. */
/** **An alert is said on a row the tree holds; it never makes one.** Its id is not always a task's: the daemon-wide
 *  alert names none, the merge queue says `queued` of a goal by its goal id (`merge-queue.ts markQueued`), and a side
 *  job — the chat's browser check — is alerted under an id of its own (`chat-browse.ts runChat`). A row guessed from
 *  one would draw a blank `queued 0m` in Working that no task ever closes. What is a task is the daemon's to say. An
 *  alert can still reach a client before its task's creation does (`goal-plan-filing.ts filePlanTasks` pins before it
 *  publishes), so the last one said of an id with no row is kept aside and goes on the row when the row comes (`born`);
 *  of an id never filed it is drawn nowhere. */
/** **A row that begins starting starts its clock there** (row 59): a goal's task waited minutes `after #N`, and a
 *  clock run from its filing would read `4m30s` on a spec begun a second ago. Each later step keeps the clock. */
const waits = (t: Tree, e: Extract<TaskEvent, { type: 'task.alert' | 'task.resumed' }>): Tree => {
  if (e.type === 'task.resumed') return withTask(t, e.taskId, { ...rowState('queued'), report: null, lastAction: '', endedAt: null });
  const was = t.tasks[e.taskId];
  if (was === undefined) return { ...t, early: { ...t.early, [e.taskId]: e } };
  const begins = was.state === 'queued' && isStartingRow(e.detail) && !isStartingRow(was.lastAction);
  const turned = roomHead(e.detail) !== roomHead(was.lastAction);
  return withTask(t, e.taskId, { lastAction: e.detail, wait: openWait(was, e), ...(begins ? { startedAt: e.at, paused: fromStart(was.paused, e.at) } : {}), ...(turned ? { headAt: e.at } : {}), ...unreadPatch(was, e.detail), ...queueOf(e), ...(e.kind === 'room' ? { tab: e.tab } : {}) });
};

/** A row just made takes what was said of it before it was. A row is made once, so this is said once. */
const born = (was: Tree, t: Tree): Tree => (t.order === was.order ? t : t.order.slice(was.order.length).flatMap((id) => t.early?.[id] ?? []).reduce(waits, t));

/** Its merge queued, or sent back out of the queue (`harness/merge-queue.ts`); no word on it otherwise. */
const queueOf = (e: Extract<TaskEvent, { type: 'task.alert' }>): Partial<TaskNode> => (e.kind === 'queued' ? { inQueue: e.at } : e.kind === 'queue-out' ? { inQueue: 0 } : {});

/** What is said **about** a row rather than of its run: it waits, it came back, it left the crew, you named it, where it lands. */
type MarkEvent = Extract<TaskEvent, { type: 'task.alert' | 'task.resumed' | 'task.dismissed' | 'task.renamed' | 'task.landing' }>;
const MARK_TYPES: ReadonlySet<string> = new Set(['task.alert', 'task.resumed', 'task.dismissed', 'task.renamed', 'task.landing']);
const isMarkEvent = (e: TaskEvent): e is MarkEvent => MARK_TYPES.has(e.type);

const reduceMark = (t: Tree, e: MarkEvent): Tree => {
  switch (e.type) {
    case 'task.dismissed': return withTask(t, e.taskId, { dismissed: true });
    case 'task.renamed': return withTask(t, e.taskId, { name: e.name });
    case 'task.landing': return withTask(t, e.taskId, { branch: e.branch, landsOn: e.landsOn, ...(e.publishes === undefined ? {} : { publishes: e.publishes }), ...(e.pushed === undefined ? {} : { pushed: e.pushed }) });
    case 'task.alert': return waits(e.kind === 'pr' ? { ...t, prNews: t.prNews + 1 } : t, e);
    case 'task.resumed': return waits(t, e);
  }
};

const reduceRun = (t: Tree, e: Exclude<TaskEvent, MarkEvent>): Tree => {
  switch (e.type) {
    case 'task.created':
      return filed(t, e.taskId, { brief: e.brief, startedAt: e.at, ...modeOf(e), ...(e.origin === undefined ? {} : { origin: e.origin }), ...(e.reviewOf === undefined ? {} : { reviewOf: e.reviewOf }) });
    case 'task.started':
      return started(t, e);
    case 'task.done': case 'task.failed': case 'task.paused': return ended(t, e);
    case 'task.merged':
      return withTask(t, e.taskId, { ...rowState('merged'), mergedAt: e.at, branch: e.branch, stage: '', inQueue: 0 });
  }
};

/** How many samples of burn a row keeps. Eight is what fits beside the gauge at any pane width. */
const BURN_SAMPLES = 8;

/** An effort-only switch names the model it is assigned (`task-switch.ts` emits `lease.model`), which the served one
 *  may differ from: it keeps the model it shows and any pending switch, and waits on no call. */
const retargeted = (t: Tree, { workerId, model, effort, at }: Extract<WorkerEvent, { type: 'worker.retargeted' }>): Tree =>
  model === (t.workers[workerId]?.assigned ?? t.workers[workerId]?.model) ? withWorker(t, workerId, { effort }, at) : withWorker(t, workerId, { model, assigned: model, effort, switching: model, unnamed: false, ...windowLeft(t.workers[workerId]) }, at);

const usage = (t: Tree, e: Extract<WorkerEvent, { type: 'worker.usage' }>): Tree => {
  const w = t.workers[e.workerId];
  const spent = e.usage.input + e.usage.output;
  const seen = { tokens: tokensOf(w, e.usage), burn: [...(w?.burn ?? []), spent].slice(-BURN_SAMPLES), contextTokens: e.contextTokens, costUsd: (w?.costUsd ?? 0) + e.costUsd };
  const ran = usageModel(w, e.model, e.asked);
  const next = withWorker(t, e.workerId, { ...seen, ...ran, ...windowSaid(e, ran), held: '' }, e.at);
  // The worker's own spend, and the task's (row 6). Both, because both are asked: the pane's instruments are one
  // worker's gauges, and every figure keyed to the *task* — its row, its bar, its ended line — is the whole bill.
  const task = next.tasks[e.taskId];
  const billed = withTask(next, e.taskId, { costUsd: (task?.costUsd ?? 0) + e.costUsd, estimateUsd: estimateAfter(task, e) });
  return addSpend(billed, adapterOf(billed, e.workerId), spent, e.costUsd);
};

/** What a worker's CLI says it has left, on its node (task row 115, `tree-board.ts meterPatch`); a worker the tree has not met is not made up from it. */
const metered = (t: Tree, e: Extract<WorkerEvent, { type: 'worker.meter' }>, w = t.workers[e.workerId]): Tree => (w === undefined ? t : withWorker(t, e.workerId, meterPatch(w, e.meter), e.at));

/** **What a task has cost, and the gauge that stands in where nothing priced it** — the one shape `units.ts`
 *  draws a spend from (`spendOf`, `spendCells`), so a row, a bar, an ended line and a pane's foot can never say
 *  four different numbers about one task (R7, the drive's row 6). The money is the task's; the context is the
 *  worker's, because a window is a thing one session has. */
export const taskSpend = (t: Tree, taskId: string): Spend => ({
  costUsd: t.tasks[taskId]?.costUsd ?? 0,
  estimateUsd: t.tasks[taskId]?.estimateUsd ?? 0,
  contextTokens: lastWorkerOf(t, taskId)?.contextTokens ?? 0,
});

/** The worker a task is on now: the last one it started, because a rotation leaves the one before it in place
 *  (R16). One owner, so a row, a pane and the status line can never name three different workers for one task. */
export const lastWorkerOf = (t: Tree, taskId: string): WorkerNode | null => {
  const last = t.tasks[taskId]?.workers.at(-1);
  return last === undefined ? null : (t.workers[last] ?? null);
};

const rotated = (t: Tree, e: Extract<WorkerEvent, { type: 'worker.rotated' }>): Tree => {
  const from = t.workers[e.from];
  const marked = withWorker(t, e.from, { state: 'rotated' }, e.at);
  const task = withTask(marked, e.taskId, { workers: [...(t.tasks[e.taskId]?.workers ?? []), e.to] });
  return withWorker(task, e.to, { adapter: e.adapter ?? from?.adapter ?? '', taskId: e.taskId, state: 'working', ...(e.model === undefined ? {} : { model: e.model, assigned: e.model }) }, e.at);
};

/** A card up holds its worker and its task's clock. **The worker carries the card's task** — one a card made, a film's
 *  or a side worker's, has none of its own, so its task's end would never reach it. A card with no task
 *  (`ref.taskId` null, `permissions.ts`) leaves the worker on the task it has. */
const asked = (t: Tree, e: Extract<WorkerEvent, { type: 'permission.request' }>): Tree => ({ ...withWorker(held(t, e.taskId, e.at), e.workerId, e.taskId === '' ? { state: 'waiting' } : { state: 'waiting', taskId: e.taskId }, e.at), asking: { ...t.asking, [e.requestId]: e.workerId } });

/** A card answered moves **its own** worker back to working, once no other card of that worker's is still open. It
 *  flipped every waiting worker, on any repo's decision (loose-ends filed #3). A decision for a card this client never
 *  saw — another repo's, or one raised before it attached — moves nothing. */
const decided = (t: Tree, e: Extract<WorkerEvent, { type: 'permission.decision' }>): Tree => {
  const { [e.requestId]: workerId, ...asking } = t.asking;
  const w = workerId === undefined ? undefined : t.workers[workerId];
  if (w === undefined) return { ...t, asking };
  const ran = released(t, w.taskId, e.at);
  const open = Object.values(asking).includes(w.workerId);
  return open || w.state !== 'waiting' ? { ...ran, asking } : { ...withWorker(ran, w.workerId, { state: 'working' }, e.at), asking };
};

/** A top-level tool call updates the worker; one under a subagent adds or updates that subagent's row. */
const toolSeen = (t: Tree, e: Extract<WorkerEvent, { type: 'worker.tool' }>): Tree =>
  e.parent === null
    ? withWorker(t, e.workerId, { lastTool: e.name, state: 'working', held: '' }, e.at)
    : withWorker(t, e.workerId, { subagents: { ...t.workers[e.workerId]?.subagents, [e.parent]: e.name }, state: 'working', held: '' }, e.at);

/** Keeping the *tail* of a token stream is what put `guously t` on the screen: the head of the current sentence is what
 *  a developer reads, so the stream restarts at each sentence and is clipped, not sliced. A worker whose whole answer is
 *  its structured report has nothing to say here — a row that reads `{"kind"…` is the payload on screen, which E38
 *  forbids (§13, complaint 7). */
/** What the next words are joined onto. A sentence cut to its room lost its end with the cut, so nothing after it was
 *  ever read as a new sentence: the row kept the first long one for the whole run and gained one `…` for each thing
 *  said after it (`Spec: Accept: WHEN formatCents(1234) is called, THE………………`, 2026-11-27). The runner says whole
 *  sentences (`harness/legs.ts`), so what follows a cut one starts the next. */
const uncut = (now: string): string => (now.endsWith(CUT) ? '' : now);
const spoke = (t: Tree, e: Extract<WorkerEvent, { type: 'worker.text' }>): Tree => {
  // Its spec line in plain words (`spec-said.ts`): the crew's row and the chat's card said `Accept: WHEN …, THE SYSTEM…`.
  const said = specSaid(sentenceOf(joinSaid(uncut(t.workers[e.workerId]?.now ?? ''), e.text)));
  return said.trimStart().startsWith('{') ? t : withWorker(t, e.workerId, { now: clip(said, NOW_CHARS) }, e.at);
};

/** **A worker whose terminal is still drawing is not quiet** (task row 105). A CLI that is thinking shows its spinner
 *  ("Tempering… (39s)") and sends no call, no words and no usage, so the board said `quiet 1m` beside a sidebar that
 *  said `working`. A working worker's moving screen counts as its news — at most every ten seconds, so a spinner's
 *  every frame is not a new tree. */
const SCREEN_NEWS_MS = 10_000;
const drawing = (t: Tree, e: Extract<WorkerEvent, { type: 'worker.screen' }>, w = t.workers[e.workerId]): Tree => (w?.state !== 'working' || e.at - w.lastAt < SCREEN_NEWS_MS ? t : withWorker(t, e.workerId, {}, e.at));

const reduceWorkerEvent = (t: Tree, e: WorkerEvent): Tree => {
  switch (e.type) {
    case 'worker.text': return spoke(t, e);
    case 'worker.tool': return toolSeen(t, e);
    case 'worker.usage': return usage(t, e);
    case 'worker.rotated': return rotated(t, e);
    case 'worker.retargeted': return retargeted(t, e);
    case 'worker.meter': return metered(t, e);
    case 'worker.screen': return drawing(t, e);
    case 'permission.request': return asked(t, e);
    case 'permission.decision': return decided(t, e);
  }
};

/** Whether a check's event still speaks for the row: it runs between `running` and `verifying` (`tasks.ts`), and one
 *  heard after the row was stopped, paused or queued again changes nothing. The board row after every write corrects a
 *  client that missed a step (`row-news.ts rowNews`). */
const inCheck = (t: Tree, taskId: string): boolean => ['running', 'verifying'].includes(t.tasks[taskId]?.row ?? '');
/** What a row wears when the gate refused it or nobody answered its question: the reason, on the row, where
 *  the flow map puts it (UITodo C) — never a line of prose in the conversation. A refusal hands the task back to
 *  its worker (or to the judge's card, which outranks the stage on the row); a pass keeps `verify` until the
 *  finish, which is the next event on the bus. */
const reduceOutcome = (t: Tree, e: Extract<Stamped, { type: 'task.verified' | 'task.answered' }>): Tree => {
  if (e.type === 'task.verified') { const returned = returnedFor(e.checks.filter((k) => !k.ok)); return e.passed || !inCheck(t, e.taskId) ? t : withTask(t, e.taskId, { ...rowState('running'), lastAction: returned.said, returned, stage: 'worker', checks: [] }); }
  return e.from === 'parked' ? withTask(t, e.taskId, { lastAction: `parked on a question: ${clip(e.question, NOW_CHARS)}` }) : t;
};

/** The gates, as stages on the row (fix 5): the verifier running, the change under review — and the review's
 *  verdict ending it, a must-fix no fix task took said on the row (S137). A review that never prices never sets it. */
type StageEvent = Extract<Stamped, { type: 'task.verifying' | 'review.priced' | 'task.reviewed' | 'task.review-accepted' }>;
const STAGE_TYPES: ReadonlySet<string> = new Set(['task.verifying', 'review.priced', 'task.reviewed', 'task.review-accepted']);
const isStageEvent = (e: Stamped): e is StageEvent => STAGE_TYPES.has(e.type);
const reduceStage = (t: Tree, e: StageEvent): Tree => {
  if (e.type === 'task.verifying') return inCheck(t, e.taskId) ? withTask(t, e.taskId, { ...rowState('verifying'), stage: 'verify', checks: e.checks }) : t;
  return withTask(t, e.taskId, reviewPatch(e, t.tasks[e.taskId]));
};

// `costUsd` on the row is the **task's** total, summed off the ledger by the daemon — so it goes on the task
// (row 6). It was put on the last worker, which read as that worker having spent the whole task's money; and
// a worker's own share is not a thing the row carries, so a restored worker has no price of its own and its
// gauge draws the context it used instead — the same honest fallback a plan login gets (`units.ts spendOf`).
/** A board row's worker, as the row says it. */
const rowWorker = (r: BoardRow): Partial<WorkerNode> => ({ adapter: r.adapter ?? '', taskId: r.id, state: r.state === 'running' ? 'working' : r.state === 'failed' ? 'failed' : 'done', contextTokens: r.contextTokens, lastTool: toolOf(r), model: r.model ?? '', unnamed: r.modelUnnamed === true, startedAt: r.at, lastAt: r.updatedAt, held: heldOf(r), ...(r.meter === undefined ? {} : { meter: r.meter, ...meterGauge(r.meter) }) });

/** One board row into the tree: a `task.row` for a task it has not seen. */
const restoreRow = (tree: Tree, r: BoardRow): Tree => {
  const t = filed(tree, r.id, taskPatch(r));
  return r.workerId === null ? t : withWorker(t, r.workerId, rowWorker(r), r.updatedAt);
};

/** A `task.row` (scale step 6b): a row the tree holds takes what the row says best; one it has not seen comes in whole;
 *  one removed leaves the crew. */
const rowed = (t: Tree, { taskId, row }: Extract<Stamped, { type: 'task.row' }>): Tree => {
  const was = t.tasks[taskId];
  if (was === undefined) return row === null ? t : restoreRow(t, row);
  return withTask(t, taskId, row === null ? { dismissed: true } : livePatch(was, row));
};

const reduceRest = (t: Tree, e: Stamped): Tree => (e.type === 'task.row' ? rowed(t, e) : e.type === 'merge.conflicted' ? withTask(t, e.workId, { conflicted: e.files.length > 0 ? true : undefined }) : isHeldEvent(e) ? reduceHeld(t, e) : t);

const reduced = (t: Tree, e: Stamped): Tree => {
  // An approved plan is what tells the tree which tasks belong together (A1).
  if (e.type === 'goal.approved') return e.taskIds.reduce((acc, id) => withTask(acc, id, { goal: e.goalId }), t);
  if (e.type === 'task.verified' || e.type === 'task.answered') return reduceOutcome(t, e);
  if (isStageEvent(e)) return reduceStage(t, e);
  if (e.type === 'wip.changed') return { ...t, ...slotsPatch(t, e) };
  if (isTaskEvent(e)) return isMarkEvent(e) ? reduceMark(t, e) : reduceRun(t, e);
  if (isWorkerEvent(e)) return reduceWorkerEvent(t, e);
  return isAskEvent(e) ? reduceAsk(t, e) : reduceRest(t, e);
};

export const reduceTree = (t: Tree, e: Stamped): Tree => born(t, readerMoved(waitOver(reduced(t, e), e), e));

/** The board as persisted by the daemon: what a client shows the moment it connects, before any event arrives — in
 *  one pass. A row at a time through `withTask` copied every task before it: a switch to a 2,000-task project held
 *  the window 140-230 ms (`held by cloneObject ← withTask`, 2026-10-23), and 20,000 rows took 22 s. */
export const restoreTree = (rows: readonly BoardRow[]): Tree => {
  const tasks: Record<string, TaskNode> = {};
  const workers: Record<string, WorkerNode> = {};
  const order: string[] = [];
  for (const r of rows) {
    const was = tasks[r.id];
    if (was === undefined) order.push(r.id);
    tasks[r.id] = taskNode(was, r.id, taskPatch(r));
    if (r.workerId !== null) workers[r.workerId] = workerNode(workers[r.workerId], r.workerId, rowWorker(r), r.updatedAt);
  }
  return { ...emptyTree(), tasks: taskTable(carriersRestored(tasks, order)), workers, order };
};

/** The tokens the workers of a goal's tasks have spent (T19 row 6): what the status row sets its estimate against. */
export const spentOnGoal = (t: Tree, goalId: string): number =>
  Object.values(t.workers).filter((w) => t.tasks[w.taskId]?.goal === goalId).reduce((n, w) => n + w.tokens.input + w.tokens.output, 0);
