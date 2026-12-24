// The board beside the Briefy tab (the owner, 2026-09-24: "lock this board design"), as data. Three sections that
// never move — what needs you, what is running, the pull requests — one row each, and the lit row's detail. Pure:
// the frame in, the rows out; `cockpit-board.ts` draws them.
//
// Nothing here decides anything a second time (R7). A task's column is `core/board.ts`'s, the one the Deck and a
// drop read; its mark is the sidebar's; what can be done with it next is the chips a reply offers (`offer.ts`);
// its span and its spend are written the way every screen writes them. The board is one more way of *reading*
// the crew, so it can never say a thing about a row the sidebar or the chat would say differently.
import { columnOf } from '../../core/board.js';
import { followsItsWork, landsElsewhere, nothingOfYours, readyKind, reviewOut } from './board-waits.js';
import { holderOf } from '../../core/limits.js';
import { afterOf } from '../../core/words.js';
import { executionFor } from '../verification.js';
import { forTask, offerRow, type Chip } from '../offer.js';
import { heldDue } from '../paint/living.js';
import { c, widthOf, type Cell, type Ink } from '../paint/model.js';
import { BOARD_PANE, DIFF_PANE, tabOf } from '../cockpit-tree.js';
import { markOf, type State } from './cockpit-sidebar.js';
import { lastVerbOf, stageOf } from './live-fact.js';
import { liveWorkers, roomState, startingTask } from './crew.js';
import type { PrWire } from '../../core/rpc.js';
import { saysStanding } from '../../harness/severity.js';
import { lastWorkerOf, type TaskNode, type WorkerNode } from '../tree.js';
import type { FrameInput } from './frame.js';
import { goalCardOnTop, goalRows } from './board-goals.js';
import { taskChanges } from '../tree-board.js';
import { boardFacts, boardDay, boardIndex, hasLanded, keepBoardIndex, landedAt, landedToday, nextMerge } from './board-index.js';
import { boardMark } from './board-cells.js';
import { boardAgent, boardTime, inspectorFacts, inspectorHead, inspectorInput, type InspectorInput, type InspectorTask } from './board-inspector.js';
import type { PlanItem } from '../../core/worker-plan.js';
import { boardView } from './board-view.js';
import { prRow } from './board-pr.js';
import { rowTitle } from '../work-title.js';

export type BoardRow = Pick<TaskNode, 'change' | 'review' | 'plan' | 'mergedAt' | 'goalLandedAt' | 'tokensSpent'> & {
  /** A6's PR interface for the details band: the same typed snapshot the one-line row reads. */
  readonly pr?: PrWire;
  /** Known check news for the selected row's tabs; absent until a check speaks. Never resolves cells. */
  readonly check?: 'passed' | 'failed' | 'running' | 'not run';
  /** Cheap, cached column widths; the pane never reads full offscreen words just to measure its grid. */
  readonly measure?: { readonly id: number; readonly word: number };
  /** Searchable facts, without resolving a row's presentation. */
  readonly search?: string;
  /** Resolve presentation only after the viewport cut. Ordinary callers can still read the lazy fields below. */
  readonly read?: (view: RowView) => BoardRow;
  /** What the lit row is remembered by: a task's id, or `#<n>` for a pull request. */
  readonly key: string;
  readonly section: BoardSection;
  /** What the row is, as its right-click menu reads it (task row 74, `row-menu.ts BOARD_MENU`). */
  readonly kind: BoardKind;
  readonly mark: Cell;
  /** `84` for a task, `#2` for a pull request — the two never read as one number. */
  readonly id: string;
  readonly title: string;
  /** The one word at the right: what the row needs, or how long it has run. */
  readonly word: Cell;
  /** The word is the reason a waiting row waits: it is drawn at every width. */
  readonly reasoned?: boolean;
  readonly time?: Cell | undefined;
  readonly agent?: string | undefined;
  /** When the word next reads otherwise by the clock, for the list to ask only while the row is in view (`headDue`'s
   *  rule): a running row cut off below the fold asked for a plan of the whole board every wall second. */
  readonly wordDue?: number | undefined;
  /** The detail's first line, and its words under it. */
  readonly head: readonly Cell[];
  /** When the head next reads otherwise by the clock — a running span's next words — for the detail that draws it to
   *  ask (`living.ts heldDue`); absent, it reads the same whatever the clock (task 496). */
  readonly headDue?: number | undefined;
  readonly body: string;
  /** Cheap selected-row sizing facts, available before resolving any presentation. */
  readonly answers?: readonly string[];
  readonly steps?: readonly PlanItem[];
  readonly numbers?: readonly Cell[];
  readonly facts?: readonly { readonly label: string; readonly value: string }[];
  /** What can be done with it next — the reply's own chips, so a key means one thing everywhere. */
  readonly chips: readonly Chip[];
  /** The task ⏎ opens on a worker tab. */
  readonly opens: string;
  /** The repo ⏎ moves this window to, on a row that is another repo's. */
  readonly repo?: string;
  /** It waits on you: its word is spoken in its state's colour, and the Briefy tab's chip counts it. */
  readonly loud: boolean;
};

import type { Board, BoardSection, RowView } from './board-types.js';
export type { Board, BoardSection } from './board-types.js';

/** What a task's column makes of it on the board, or null for a row that is over. */
type Kind = 'answer' | 'asks' | 'merge' | 'turn' | 'failed' | 'resume' | 'working' | 'landing' | 'starting' | 'stopping' | 'closed' | 'queued';
/** A task's kind, a pull request, or a row of `board-goals.ts`: a loose card, a goal, another repo that waits on you. */
export type BoardKind = Kind | 'pr' | 'card' | 'planning' | 'ready' | 'elsewhere';

/** Each kind: its section, the state its mark wears (the sidebar's words, so the marks agree), and whether its
 *  word is spoken in that state's colour — only the words that need you are. */
const KINDS: Readonly<Record<Kind, { readonly section: BoardSection; readonly state: State; readonly loud: boolean }>> = {
  answer: { section: 'needs you', state: 'blocked', loud: true },
  // One of your own agents asks you in its CLI — a question, or its sign-in — and one at rest on its prompt: your turn.
  asks: { section: 'needs you', state: 'blocked', loud: true },
  merge: { section: 'needs you', state: 'done', loud: true },
  turn: { section: 'needs you', state: 'idle', loud: true },
  failed: { section: 'needs you', state: 'failed', loud: true },
  resume: { section: 'needs you', state: 'paused', loud: true },
  working: { section: 'running', state: 'working', loud: false },
  // Its merge waits in the merge queue (`tree.ts inQueue`): Briefy's own work while the suite runs with it — nothing of it
  // needs you, so it is never `merge` under needs you again (the alive design, 2026-10-23).
  landing: { section: 'landing', state: 'working', loud: false },
  starting: { section: 'running', state: 'starting', loud: false },
  stopping: { section: 'running', state: 'stopping', loud: false },
  // An agent whose CLI ended, open again on a press: nothing of it waits on you, and nothing of it works either.
  closed: { section: 'running', state: 'closed', loud: false },
  queued: { section: 'running', state: 'idle', loud: false },
};

/** Needs-you rows in the order they cost you: a worker stopped on a question first, then work that is finished
 *  and waiting — an agent whose turn ended is one — then what went wrong, then what is paused; within each, the one
 *  that has waited longest first (task row 80). Running rows: moving, stopping, waiting a slot. */
const RANK: readonly Kind[] = ['answer', 'asks', 'merge', 'turn', 'failed', 'resume', 'working', 'starting', 'stopping', 'closed', 'queued', 'landing'];

/** Whether a row of this kind waits on you — what its menu knows of it (task row 80). A pull request's stop is its own. */
export const loudKind = (kind: BoardKind): boolean => kind === 'card' || kind === 'ready' || kind === 'elsewhere' || (kind !== 'pr' && kind !== 'planning' && KINDS[kind].loud);

/** A task's kind on the board. `core/board.ts` owns the column; the board only splits `inbox` — a task a pause
 *  left waiting on `/resume` is yours, one waiting on a slot is not — and leaves a stop you made off the list. */

const kindOf = (f: FrameInput, t: TaskNode): Kind | null => {
  const column = columnOf(t.state, { waiting: f.live.waiting.has(t.taskId), review: landsElsewhere(t) });
  if (column === 'needs you') return 'answer';
  if (column === 'ready') return readyKind(t);
  if (column === 'failed') return nothingOfYours(t) ? null : 'failed';
  if (column === 'running') return runningKind(f, t);
  if (column === 'inbox') return t.state === 'paused' ? 'resume' : startingTask(t) ? 'starting' : 'queued';
  return null;
};

/** **An agent's own CLI is read as the sidebar reads it** (task row 80): its task stays `running` while the CLI is open
 *  (`harness/rooms.ts`), so the board said `working` over an agent asking you, or at rest on its prompt, while the
 *  sidebar said so — and the board may never say a row differently from the sidebar. */
const ROOM_KIND: Readonly<Record<string, Kind>> = { blocked: 'asks', idle: 'turn', closed: 'closed' };
const runningKind = (f: FrameInput, t: TaskNode): Kind => (f.live.stopping.has(t.taskId) ? 'stopping' : (ROOM_KIND[roomState(t) ?? ''] ?? 'working'));

/** Since when a row has waited on you, for the order within its kind: the card's hold, the agent's head word, the end. */
const waitedSince = (t: TaskNode, kind: Kind): number => (kind === 'answer' ? (t.paused.since ?? t.startedAt) : kind === 'asks' || kind === 'turn' ? t.headAt : KINDS[kind].loud ? (t.endedAt ?? 0) : 0);

/** The word a row wears at its right — what it needs from you, where it needs anything — and the state the
 *  detail's first line names. */
const WORDS: Readonly<Record<Kind, string>> = { answer: 'asks you', asks: 'asks you', merge: 'ready', turn: 'your turn', failed: 'failed', resume: 'resume', working: 'writing', landing: 'landing', starting: 'starting', stopping: 'stopping', closed: 'closed', queued: 'queued' };

/** **A queued row says what it waits on** (row 59): `after 131`, or `after 132+2` for three — the board's ids carry no
 *  `#`, and the word stays short so the titles keep their room. One waiting for a slot names what holds it, `plan 85% used`; `queued`
 *  is left for a row nothing has explained yet. */
const queuedWord = (t: TaskNode): string => {
  const [first, ...more] = afterOf(t.lastAction);
  return first === undefined ? holderOf(t.lastAction) || WORDS.queued : `after ${first}${more.length === 0 ? '' : `+${String(more.length)}`}`;
};

const wordText = (t: TaskNode, kind: Kind, w: WorkerNode | undefined): string => {
  if (hasLanded(t, kind)) return t.state === 'merged' ? 'landed' : 'on goal';
  if (kind === 'working') return t.stage === 'verify' ? 'testing' : reviewOut(t) ? 'reviewing' : w?.now.startsWith('draft') === true ? 'drafting' : 'writing';
  return kind === 'queued' ? queuedWord(t) : WORDS[kind];
};
const wordInk = (kind: Kind): Ink => kind === 'answer' || kind === 'asks' ? 'warn' : kind === 'merge' ? 'ok' : kind === 'failed' ? 'fail' : 't3';

/** A row's mark: the state's, breathing while the row is work in progress and motion is on. */
const markFor = (input: RowInput): Cell => {
  const mark = markOf(KINDS[input.kind].state, input.marks);
  return boardMark(input.kind, input.facts.plan, { now: input.inspector.now, alive: input.alive }, mark);
};

/** The rows whose detail says what is happening now rather than how it ended. */
const SAYS_NOW: ReadonlySet<Kind> = new Set(['working', 'landing', 'starting', 'stopping', 'answer', 'asks', 'turn', 'closed', 'queued']);

const SEP = ' · ';

/** Gate, card and settled reasons retain priority over the worker's latest words. */
const currentWords = (input: RowInput): string => {
  const { task: t, kind } = input;
  if (kind === 'working' && stageOf({ tasks: { [t.taskId]: t } }, t.taskId) === null) return lastVerbOf({ calls: { [t.taskId]: input.calls ?? [] } }, t.taskId, input.spoken) ?? t.lastAction;
  return SAYS_NOW.has(kind) ? t.lastAction : t.summary;
};

/** The detail's words: the card's question where it is the one up, the reason a row stopped where it has one,
 *  what the worker last did while it runs, and the brief under all of them. */
const bodyOf = (input: RowInput): string => {
  const { task: t, kind, question } = input;
  if (kind === 'answer' && question !== undefined) return question;
  // A starting row says its step, a queued one what it waits on (row 59) — it showed the brief, and nothing said why.
  const why = currentWords(input);
  const said = why !== '' ? why : t.brief;
  // A done row's must-fix that no fix task took, or a review that could not read it, is said before its summary (S137): it read the summary alone.
  const body = kind === 'merge' && saysStanding(t.lastAction) ? `${t.lastAction}${SEP}${said}` : said;
  return input.execution === '' ? body : `${body}\n${input.execution}`;
};

/** The same for the word: every row's is built, the rows in view ask (`cockpit-board.ts windowed`). */
const worded = (input: RowInput): Pick<BoardRow, 'word' | 'reasoned' | 'wordDue' | 'time' | 'agent'> => {
  const time = heldDue(() => c('t4', boardTime(input.task, input.inspector.now, { landing: input.kind === 'landing' })));
  return { word: c(wordInk(input.kind), input.word), ...(input.kind === 'queued' && input.word !== WORDS.queued ? { reasoned: true } : {}), time: time.value, agent: input.inspector.agent, ...(Number.isFinite(time.asked) ? { wordDue: time.asked } : {}) };
};

type RowInput = {
  readonly task: InspectorTask & Pick<TaskNode, 'brief' | 'state' | 'summary' | 'lastAction' | 'stage' | 'checks' | 'landsOn' | 'goal' | 'review' | 'mode'>;
  readonly inspector: InspectorInput;
  readonly kind: Kind;
  readonly placement: Pick<BoardRow, 'section' | 'kind' | 'loud'>;
  readonly facts: ReturnType<typeof boardFacts>;
  readonly title: string;
  readonly word: string;
  readonly calls: FrameInput['watched']['calls'][string] | undefined;
  readonly spoken: string | undefined; readonly execution: string;
  readonly question: string | undefined;
  readonly search: string;
  readonly marks: FrameInput['ui']['marks'];
  readonly alive: boolean;
};
const taskRow = (input: RowInput, details: Pick<BoardRow, 'body' | 'chips'>): BoardRow => {
  const { taskId } = input.task; return {
    ...input.facts, ...input.placement,
    ...inspectorHead(input.inspector, input.task, { landing: input.kind === 'landing' }),
    ...inspectorFacts(input.inspector),
    key: taskId, id: taskId, opens: taskId, mark: markFor(input),
    title: input.title, ...worded(input), ...details,
  };
};
/** Landed work retains KINDS' completed state and uses the existing read-only landing menu. */
const placement = (t: TaskNode, kind: Kind): Pick<BoardRow, 'section' | 'kind' | 'loud'> =>
  hasLanded(t, kind) ? { section: 'done today', kind: 'landing', loud: false } : { section: KINDS[kind].section, kind, loud: KINDS[kind].loud };

type Kept<T> = { readonly deps: readonly unknown[]; readonly at: number; readonly until: number; readonly value: T };
const entries = new WeakMap<TaskNode, Kept<BoardRow> & { readonly key: InspectorTask }>();
const presentations = new WeakMap<InspectorTask, Kept<BoardRow> & { readonly view: readonly unknown[] }>();
type TaskIndex = Kept<readonly BoardRow[]> & { readonly tasks: FrameInput['live']['tree']['tasks']; readonly waiting: ReadonlySet<string>; readonly stopping: ReadonlySet<string>; readonly workers: ReadonlyMap<string, WorkerNode>; readonly positions: ReadonlyMap<string, number>; readonly mergeDue: number };
const indexes = new WeakMap<FrameInput['live']['tree']['order'], TaskIndex>();
const sameDeps = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const fresh = <T>(kept: Kept<T> | undefined, deps: readonly unknown[], now: number): kept is Kept<T> => kept !== undefined && now >= kept.at && now < kept.until && sameDeps(kept.deps, deps);
const rowInput = (f: FrameInput, t: TaskNode, kind: Kind, w: WorkerNode | undefined): RowInput => {
  const worker = w ?? lastWorkerOf(f.live.tree, t.taskId) ?? undefined;
  return {
    task: { taskId: t.taskId, startedAt: t.startedAt, endedAt: t.endedAt, paused: t.paused, inQueue: t.inQueue,
      brief: t.brief, state: t.state, summary: t.summary, lastAction: t.lastAction, stage: t.stage, checks: t.checks, landsOn: t.landsOn, goal: t.goal, mode: t.mode, ...(t.review === undefined ? {} : { review: t.review }) },
    inspector: inspectorInput(f, t, worker), kind, placement: placement(t, kind), facts: boardFacts(f, t),
    // Your name, then what you asked; unnamed, its title (`work-title.ts rowTitle`, 2026-10-29).
    title: rowTitle(t.taskId, { tasks: f.live.tree.tasks, goals: f.conversation.screen.names }), word: wordText(t, kind, worker),
    calls: f.watched.calls[t.taskId], spoken: w?.now, question: f.question?.taskId === t.taskId ? f.question.text : undefined, marks: f.ui.marks, alive: f.live.alive === true, execution: executionFor(f.watched.verification, t.taskId, f.watched.made),
    search: `${t.taskId} ${t.name} ${t.brief} ${boardAgent(f, w)} ${w?.model ?? ''}`.toLowerCase(),
  };
};
const rowDeps = (input: RowInput, f: FrameInput): readonly unknown[] => {
  const i = input.inspector;
  return [i.agent, i.identity, i.context, input.kind, input.title, input.word, input.calls, input.spoken, input.execution, input.question, input.marks, input.alive, f.look.theme, f.look.depth, input.facts.check, i.answers, i.steps];
};

const lazyRow = (f: FrameInput, t: TaskNode, kind: Kind, w: WorkerNode | undefined): BoardRow => {
  const input = rowInput(f, t, kind, w); return keptRow(t, input, rowDeps(input, f));
};
/** This scope must never receive a frame, tree or watched state: its closures outlive their source. */
const keptRow = (t: TaskNode, input: RowInput, deps: readonly unknown[]): BoardRow => {
  const { task: clock } = input, { now } = input.inspector;
  const { taskId } = clock;
  const was = entries.get(t), key = was?.key ?? input.task;
  if (fresh(was, deps, now)) return was.value;
  let body: string | undefined, chips: readonly Chip[] | undefined;
  const details = {
    get body() { return body ??= bodyOf(input); },
    get chips() { return chips ??= forTask(taskId, offerRow({ tasks: { [taskId]: input.task } }, taskId)); },
  };
  const measured = heldDue(() => {
    boardTime(clock, now, { landing: input.kind === 'landing' });
    return { id: widthOf(taskId), word: widthOf(input.word) };
  });
  const read = (view?: RowView): BoardRow => {
    if (view !== undefined && ![view.width, view.id, view.word].every((n) => Number.isSafeInteger(n) && n >= 0)) throw new RangeError('board row widths must be nonnegative safe integers');
    // Share the compact key across clock/view changes without capturing the source task.
    const kept = presentations.get(key);
    // A field read (including the Changes head) reuses the current view without evicting its sizing/selection.
    const keys = view === undefined ? kept?.view ?? [] : [view.width, view.id, view.word, view.selected];
    if (fresh(kept, deps, now) && sameDeps(kept.view, keys)) return kept.value;
    const value = taskRow(input, details);
    presentations.set(key, { deps, view: keys, at: now, until: Math.min(value.headDue ?? Infinity, value.wordDue ?? Infinity), value });
    return value;
  };
  const value: BoardRow = {
    ...input.facts, answers: input.inspector.answers, steps: input.inspector.steps,
    key: taskId, id: taskId, ...input.placement, opens: taskId, measure: measured.value, read, search: input.search,
    get mark() { return read().mark; }, get title() { return read().title; }, get word() { return read().word; },
    get wordDue() { return read().wordDue; }, get head() { return read().head; }, get headDue() { return read().headDue; },
    get body() { return details.body; }, get chips() { return details.chips; }, get time() { return read().time; }, get agent() { return read().agent; },
    get numbers() { return inspectorFacts(input.inspector).numbers ?? []; }, get facts() { return inspectorFacts(input.inspector).facts ?? []; },
  };
  entries.set(t, { key, deps, at: now, until: Math.min(measured.asked, input.placement.section === 'done today' ? boardDay(now).end : Infinity), value });
  return value;
};
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a === b || a.size === b.size && [...a].every((id) => b.has(id));
const sameIndex = (kept: TaskIndex, deps: readonly unknown[], f: FrameInput): boolean =>
  fresh(kept, deps, f.live.now) && sameSet(kept.waiting, f.live.waiting) && sameSet(kept.stopping, f.live.stopping);
const listedKind = (f: FrameInput, t: TaskNode | undefined): Kind | null => {
  // An ended fix follows its work (`board-waits.ts`) — unless a card on it asks you now.
  if (t === undefined || t.dismissed && t.state !== 'merged' && landedAt(t) === undefined || !f.live.waiting.has(t.taskId) && followsItsWork(t)) return null;
  return (t.state === 'merged' ? null : kindOf(f, t)) ?? (landedToday(t, f.live.now) ? 'merge' : null);
};
const rowUntil = (t: TaskNode | undefined): number => t === undefined ? Infinity : entries.get(t)?.until ?? Infinity;
type RowPatch = { readonly pos: number; readonly row: BoardRow; readonly until: number };
const samePlacement = (row: BoardRow | undefined, t: TaskNode, kind: Kind): boolean =>
  row?.kind === placement(t, kind).kind && row.section === placement(t, kind).section;
const patchedRow = (f: FrameInput, kept: TaskIndex, id: string): RowPatch | undefined | null => {
  const t = f.live.tree.tasks[id];
  const kind = listedKind(f, t);
  const pos = kept.positions.get(id);
  if (kind === null && pos === undefined) return undefined;
  if (t === undefined || kind === null || pos === undefined) return null;
  const before = kept.tasks[id];
  if (before === undefined) return null;
  if (!samePlacement(kept.value[pos], t, kind) || landedAt(before) !== landedAt(t) || waitedSince(before, kind) !== waitedSince(t, kind)) return null;
  return { pos, row: lazyRow(f, t, kind, kept.workers.get(id)), until: rowUntil(t) };
};

/** A task's speech usually changes its own words, not its lane or rank. Keep the index and replace only
 *  those entries; a structural change takes the complete ranking below. */
const patchedRows = (f: FrameInput, kept: TaskIndex): Pick<TaskIndex, 'value' | 'until' | 'mergeDue'> | null => {
  const ids = taskChanges(kept.tasks, f.live.tree.tasks);
  if (ids === null) return null;
  const updates: RowPatch[] = [];
  let until = kept.until, mergeDue = kept.mergeDue;
  for (const id of ids) {
    mergeDue = Math.min(mergeDue, nextMerge(f.live.tree.tasks[id], f.live.now));
    const patch = patchedRow(f, kept, id);
    if (patch === null) return null;
    if (patch === undefined) continue;
    updates.push(patch);
    until = Math.min(until, patch.until);
  }
  if (updates.length === 0) return { value: kept.value, until: Math.min(until, mergeDue), mergeDue };
  const value = kept.value.slice();
  for (const { pos, row } of updates) value[pos] = row;
  keepBoardIndex(kept.value, value, updates.map((patch) => patch.pos));
  return { value, until: Math.min(until, mergeDue), mergeDue };
};

/** Rank cheap entries, retaining the tree's node identities. No head, chip or cell is built by this walk. */
const taskRows = (f: FrameInput): readonly BoardRow[] => {
  const { tree } = f.live;
  const deps = [tree.tasks, tree.workers, f.fronts, f.ui.marks, f.live.alive, f.look.theme, f.look.depth, f.watched.calls, f.watched.calling, f.watched.progress, f.watched.thinking, f.watched.checked, f.watched.verification, f.watched.plans, f.question?.taskId, f.question?.text, f.question?.options];
  const kept = indexes.get(tree.order);
  if (kept !== undefined && sameIndex(kept, deps, f)) return kept.value;
  if (kept !== undefined && sameIndex(kept, [kept.deps[0], ...deps.slice(1)], f)) {
    const patch = patchedRows(f, kept);
    if (patch !== null) {
      indexes.set(tree.order, { ...kept, ...patch, tasks: tree.tasks, deps, at: f.live.now });
      return patch.value;
    }
  }
  const workers = new Map(liveWorkers(f).map((w) => [w.taskId, w]));
  let mergeDue = Infinity;
  const ranked = f.live.tree.order.flatMap((id) => {
    const t = f.live.tree.tasks[id];
    mergeDue = Math.min(mergeDue, nextMerge(t, f.live.now));
    const kind = listedKind(f, t);
    return t === undefined || kind === null ? [] : [{ row: lazyRow(f, t, kind, workers.get(id)), rank: hasLanded(t, kind) ? RANK.length : RANK.indexOf(kind), since: hasLanded(t, kind) ? -(landedAt(t) ?? 0) : waitedSince(t, kind) }];
  });
  const value = ranked.sort((a, b) => a.rank - b.rank || a.since - b.since).map((r) => r.row);
  indexes.set(tree.order, { deps, at: f.live.now, until: value.reduce((due, row) => Math.min(due, rowUntil(tree.tasks[row.key])), mergeDue), mergeDue, value, tasks: tree.tasks, waiting: f.live.waiting, stopping: f.live.stopping, workers, positions: new Map(value.map((row, pos) => [row.key, pos])) });
  return value;
};

/** The board, from the frame: every section's rows, which one is lit, and where the wheel left its list. */
const boards = new WeakMap<FrameInput['live']['tree']['order'], Kept<readonly BoardRow[]>>();
const boardUntil = (f: FrameInput, rows: readonly BoardRow[]): number => Math.min(indexes.get(f.live.tree.order)?.mergeDue ?? Infinity, boardIndex(rows).landed.length > 0 ? boardDay(f.live.now).end : Infinity);
export const boardOf = (f: FrameInput, o: { readonly focused: boolean }): Board => {
  const top = tabOf(f.ui.cockpit).panes[f.ui.cockpit.front ? BOARD_PANE : DIFF_PANE]?.back;
  const tasks = taskRows(f);
  const deps = [tasks, f.live.tree.tasks, f.watched.checked, f.watched.verification, f.conversation.screen.questions, f.conversation.screen.elsewhere, f.extra.repos, f.watched.goals, f.watched.ready, f.watched.owners, f.extra.prs, f.ui.marks, f.live.alive, f.look.theme, f.look.depth, goalCardOnTop(f)];
  const kept = boards.get(f.live.tree.order);
  let rows = kept?.value ?? tasks;
  if (!fresh(kept, deps, f.live.now)) {
    const goals = goalRows(f);
    const extra = [...goals.cards, ...goals.planning];
    const done = boardIndex(tasks).sections['done today'][0] ?? tasks.length;
    rows = extra.length === 0 && f.extra.prs.length === 0 ? tasks : [...goals.cards, ...tasks.slice(0, done), ...goals.planning, ...f.extra.prs.flatMap((pr) => prRow(f, pr) ?? []), ...tasks.slice(done)];
    const until = extra.reduce((due, row) => Math.min(due, row.headDue ?? Infinity, row.wordDue ?? Infinity), Infinity);
    boards.set(f.live.tree.order, { deps, value: rows, at: f.live.now, until });
  }
  return {
    ...boardView(f, rows),
    look: f.look, now: f.live.now, seen: f.ui.cockpit.boardSeen, hasTasks: f.live.tree.order.length > 0,
    until: boardUntil(f, rows), at: f.ui.boardAt, focused: o.focused, ...(top === undefined ? {} : { top }),
  };
};

/** The row the detail speaks for: the lit one, else the first. */
export const litRow = (b: Board): BoardRow | undefined => b.rows[b.at === null ? 0 : boardIndex(b.rows).positions.get(b.at)?.pos ?? 0];

/** Resolve through the model's scalar index, including filtered rows, without reading presentation. */
export const boardSubject = (b: Board, task: string | null | undefined, f: FrameInput): BoardRow | undefined => {
  if (task === undefined) return litRow(b);
  const rows = b.all ?? b.rows;
  const row = task === null ? undefined : rows[boardIndex(rows).positions.get(task)?.pos ?? -1];
  if (row !== undefined || task === null) return row;
  const node = f.live.tree.tasks[task];
  return node === undefined ? undefined : lazyRow(f, node, kindOf(f, node) ?? 'merge', undefined);
};

/** How many rows need you: what the Briefy tab's chip counts while another tab has the screen. */
export const needsYou = (b: Board): number => boardIndex(b.all ?? b.rows).loud;
