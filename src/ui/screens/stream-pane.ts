// A headless worker's pane, drawn by Briefy (P1). The worker runs with no terminal of its own, so there is no
// vendor picture to show and nothing to crop: the pane is this — what the worker said, every call it made with
// what its answer came back as, the question it is holding on, and one living row while it works.
//
// It is the **same timeline** S7 draws (`worker.ts`), from the same reducer, so a worker's own screen and its
// pane can never come to disagree about what it did (R7). Only the last row is the pane's own: S7 has a footer
// of instruments and a key strip, and a pane inside the cockpit has the action bar under it instead — and the
// status row above that (`status-row.ts`, T18 row 1).
import { build, clipWords } from '../paint/lay.js';
import { clockDue } from '../paint/living.js';
import { movingBlink, movingClock, movingStar, type Moment } from '../paint/moving.js';
import { c, p, widthOf, type Placement, type Row, type RowHit } from '../paint/model.js';
import { briefRows, nextRow, planRow } from './pane-head.js';
import type { Cell } from '../paint/model.js';
import { liveStream, pageShown, reportedCalls, runsOnto, SAID, type Seen, type Watched } from './live-worker.js';
import { writingOf, writingOnto } from './worker-writing.js';
import { specSaid } from '../spec-said.js';
import { callRows } from './chat.js';
import { streamBlocks, type Stream } from './worker.js';
import { GLYPHS, joined, RIGHT, tailRows } from './parts.js';
import { statusRow, type StatusInput } from './status-row.js';
import { stepCall } from './live-fact.js';
import { topOf } from './scroll.js';
import { isGoalId } from '../../core/goal.js';
import type { ImageProtocol } from '../paint/image.js';
import { questionRows, runningClockCell } from './tool-rows.js';
import { foldLooks } from './turn-fold.js';
import { answerAt, answerCall, WORK, workRow } from './pane-answer.js';
import { spanOf } from '../paint/units.js';
import { taskWord } from '../../core/words.js';
import { startCardRows } from './start-card.js';
import { titleOf } from '../work-title.js';
import type { TaskNode } from '../tree.js';

/** The pane's input is the status row's (`status-row.ts`) — the same task, clock and flashes, so the rows and
 *  the row at the foot are one reading — and two things only the rows need. */
export type StreamPane = StatusInput & {
  /** The folds a press set, keyed `task:call` (`live-worker.ts` `callsOf`) and `task:turn:<n>` (`turn-fold.ts`). */
  readonly folds?: Readonly<Record<string, boolean>>;
  /** `ctrl+o` and `/details`: every fold open — runs of looking, cut lines, edits (the design, 2026-10-22). */
  readonly details?: boolean;
  /** How this terminal draws a picture (row 9). */
  readonly images?: ImageProtocol;
  /** The rows the pane shows with a next step under its live line, which a grown picture may fill. */
  readonly room?: number | undefined;
  /** How many rows the pane is scrolled back from its live end. */
  readonly back?: number;
};

const NOTHING = 'nothing yet';

/** A row a press just folded wears the flash for a few frames: the same map and the same frames the sidebar's
 *  mark and the ended row use, keyed by the task and the call, so the press is answered before the rows move.
 *  A running sub-agent's row turns its glyph here too (row 2), and a running call's clock — the last cell of its
 *  row — reads the frame's own now (design 286 slice 10): the cells that move, laid over the memoised rows rather
 *  than through them. The clock ticks on a still terminal too: it is a count, not an animation. */
const ticked = (cells: readonly Cell[], hit: CallHit | null, at: Moment): readonly Cell[] => {
  const since = hit?.since;
  if (since === undefined) return cells;
  if (hit?.inline === true) return inlineTicked(cells, since, at);
  return cells.map((cell, n) => (n === cells.length - 1 ? runningClockCell(cell, since, at) : cell));
};
type CallHit = Extract<RowHit, { kind: 'call' }>;

/** A run of looking says its clock inside its words, ` · 3s…` — the cell before its ellipsis — from two seconds on
 *  (the reference CLI's group): a look that answers at once says no time. */
const inlineTicked = (cells: readonly Cell[], since: number, moment: Moment): readonly Cell[] => {
  const at = cells.length - BEFORE_LAST;
  const shows = moment.now - since >= CLOCK_AFTER_MS;
  if (!shows) clockDue(since + CLOCK_AFTER_MS);
  return cells.flatMap((cell, n) => (n !== at ? [cell] : shows ? [{ ...cell, text: ' · ' }, { ...cell, ...movingClock(cell.ink, { from: since, short: true }, moment) }] : [{ ...cell, text: '' }]));
};
const CLOCK_AFTER_MS = 2000;
const BEFORE_LAST = 2;

/** A running call's dot, gone on the blink's off beat: the first dot of the row, its column kept — drawn again between
 *  frames (`paint/moving.ts`). */
const blinked = (cells: readonly Cell[], moment: Moment): readonly Cell[] => {
  const at = cells.findIndex((cell) => cell.text === GLYPHS.tool);
  return at < 0 ? cells : cells.map((cell, n) => (n === at ? { ...cell, ...movingBlink(cell.ink, GLYPHS.tool, moment) } : cell));
};

const flashed = (r: Row, hit: CallHit | null, i: StreamPane): readonly Cell[] => {
  const flash = hit === null ? undefined : i.flashes?.[`${i.taskId}:${hit.id}`];
  return flash === undefined ? r.cells : r.cells.map((cell) => (cell.ink === 'plain' ? cell : { ...cell, ink: flash.ink }));
};

const lit = (r: Row, i: StreamPane): readonly Cell[] => {
  const hit = r.hit?.kind === 'call' ? r.hit : null;
  const at: Moment = { now: i.now, alive: !i.still };
  const timed = ticked(flashed(r, hit, i), hit, at);
  const cells = hit?.blink === true ? blinked(timed, at) : timed;
  if (hit?.spin !== true) return cells;
  return cells.map((cell) => (cell.text === GLYPHS.tool ? { ...cell, ...movingStar(cell.ink, at) } : cell));
};

/** The timeline laid out **once per change of what it holds**. `streamRows` over four hundred calls costs
 *  1.8 ms (measured 2026-09-16, row 18) and it was paid on every frame — every tick of the clock, every notch of
 *  the wheel, every anchor before a paint — while the calls change only when one arrives. A notch on a pane at
 *  its cap painted in 10.6 ms against the 16 ms budget (E77 `e77-wheel-loaded-own`), most of it this. The
 *  timeline is replaced whole on every push (`live-worker.ts`), so its identity is the key; the width it is laid
 *  out to, the folds a press set, and the two facts the rows' inks read — whether the task still runs and
 *  whether a card is open on it (row 2) — are the rest of what the rows depend on. */
/** The pane's rows are the reference CLI's transcript (the owner, 2026-09-16): every call a block with its answer
 *  under it, and **one blank row between blocks** — `joined`, the same owner of that rhythm the conversation
 *  reads (R7). `live-worker.ts rowsOf` counts the blank into what a retired block took with it. */
type Layout = { readonly task: TaskNode | null; readonly rows: readonly Row[] };
const timelines = new WeakMap<Watched['calls'][string], Map<string, Layout>>();
/** A few simultaneous pane widths, bounded even when a finished timeline lives through hours of resizes. */
const LAYOUTS_KEPT = 8;
/** Everything the rows depend on beyond the calls themselves, as one string. */
const keyOf = (i: StreamPane, o: { readonly running: boolean }): string =>
  [String(i.to ?? RIGHT), String(o.running), String(i.waiting !== null), String(i.details === true), i.images ?? '', String(i.room), JSON.stringify(i.folds ?? {})].join(':');

const timelineOf = (i: StreamPane, seen: readonly Seen[], calls: () => Stream['calls'], o: { readonly running: boolean }): readonly Row[] => {
  // Every block shows; each run of looking folds to its line (`turn-fold.ts`).
  const fold = { taskId: i.taskId, details: i.details === true, folds: i.folds ?? {}, running: o.running, ...(i.to === undefined ? {} : { to: i.to }) };
  return keptLayout(seen, { key: keyOf(i, o), task: null }, () => joined(foldLooks(seen, streamBlocks(calls(), i.to), fold)));
};

/** A timeline's rows as last laid out for `key`, and — where they say the task itself, as a finished one's do — for that
 *  same task; laid out by `build` where none are held. */
const keptLayout = (seen: readonly Seen[], o: { readonly key: string; readonly task: TaskNode | null }, build: () => readonly Row[]): readonly Row[] => {
  const memo = timelines.get(seen) ?? new Map<string, Layout>();
  timelines.set(seen, memo);
  const had = memo.get(o.key);
  if (had?.task === o.task) return had.rows;
  const rows = build();
  const oldest = memo.keys().next().value;
  if (memo.size >= LAYOUTS_KEPT && oldest !== undefined) memo.delete(oldest);
  memo.set(o.key, { task: o.task, rows });
  return rows;
};

/** The question the worker is holding on, as the last block of its timeline (row 2): the card's words and its
 *  choices, in the pane, where the calls that led to it are. Nothing while no card is open. */
const asked = (i: StreamPane): readonly Row[] => (i.waiting === null ? [] : questionRows({ text: i.waiting, to: i.to ?? RIGHT }));

/** The words the worker is writing (`writingOf`), as they are written (the owner, 2026-10-21): a note of their own —
 *  or, where its prose runs on from the note above, **that note's last row carried on** (`writingOnto`): the note and
 *  the words laid out as the one text they become, and `over` the rows of the timeline's end they stand in for. Laid
 *  out apart from the memoised timeline, so a piece lays out these few rows and never the pane. */
const writingRows = (i: StreamPane, seen: readonly Seen[]): { readonly rows: readonly Row[]; readonly over: number } => {
  const last = seen.at(-1);
  const to = i.to ?? RIGHT;
  const note = { verb: '', fact: { kind: 'none' as const }, to };
  // Its spec lines in plain words, as the rows above say them (`worker-rows.ts callOf`, `spec-said.ts`).
  const written = (text: string): readonly Row[] => callRows({ ...note, subject: [c(SAID, specSaid(text))], writing: true });
  const onto = runsOnto(last) ? writingOnto(i, last) : null;
  if (onto !== null && runsOnto(last)) return { rows: written(onto).slice(callRows({ ...note, subject: [c(SAID, specSaid(last.subject))] }).length - 1), over: 1 };
  const text = writingOf(i);
  return { rows: text === null ? [] : written(text), over: 0 };
};

/** The most of a running call's output the pane shows: the reference CLI's own five lines. */
const PROGRESS_LINES = 5;

/** **A running call's latest lines** (`worker.progress`, the owner, 2026-10-23), under the call they come from while it is
 *  the last thing on the timeline and still runs: laid out apart from the memoised timeline, as the words being written
 *  are, so a line of output lays out these rows and never the pane. Its result replaces them. */
const progressRows = (i: StreamPane, seen: readonly Seen[]): readonly Row[] => {
  const live = i.watched.progress?.[i.taskId];
  const last = seen.at(-1);
  if (live === undefined || last?.id !== live.id || last.gave !== undefined) return [];
  return tailRows(live.lines.filter((l) => l.trim() !== '').slice(-PROGRESS_LINES), i.to ?? RIGHT);
};

/** Two runs of blocks one under the other, with the pane's blank row between them where both have rows (`joined`). */
const under = (top: readonly Row[], below: readonly Row[]): readonly Row[] => (top.length === 0 || below.length === 0 ? [...top, ...below] : joined([top, below]));

/** A task's start, while it is queued or starting and its worker has made no call (S205): the start card in place of
 *  `nothing yet`. None for a goal, which never runs, or for a task past its start. */
const cardOf = (i: StreamPane): readonly Row[] => {
  const task = i.tree.tasks[i.taskId];
  if (task === undefined || isGoalId(i.taskId) || (task.state !== 'queued' && task.state !== 'running')) return [];
  return startCardRows({ task, start: i.watched.starts?.[i.taskId] ?? {}, now: i.now, ...(i.to === undefined ? {} : { to: i.to }), ...(task.reviewOf === null ? {} : { title: titleOf(i.taskId, { tasks: i.tree.tasks, goals: i.names }) }) });
};

/** **What a review was asked, as its band says it.** Its brief is its reviewer's prompt (`review-session.ts briefFor`):
 *  words for a model, and the first thing its pane said — `You are reviewing a change, not fixing it. You are shown…`
 *  (2026-11-27). What it is called leads; the prompt stays under it for whoever opens the brief. */
const askedOf = (i: StreamPane, task: Pick<TaskNode, 'brief' | 'reviewOf'>): string => {
  const title = task.reviewOf === null ? '' : titleOf(i.taskId, { tasks: i.tree.tasks, goals: i.names });
  return title === '' ? task.brief : `${title}\n${task.brief}`;
};

/** **What a pane with nothing to draw says.** A goal runs no worker (task row 102), so its pane had only `nothing yet`
 *  beside two tasks at work (the first-time walk, 2026-11-28: `/diff g1`). It says who does its work: each task of the
 *  goal and where it stands, in the word its row says (`core/words.ts taskWord`), each cut to the pane. Any other pane
 *  with nothing — a task whose calls this client has not read — keeps the two words. */
const emptyRows = (i: StreamPane): readonly (readonly Cell[])[] => {
  const said = (text: string): readonly Cell[] => [...build('base').put('t4', clipWords(text, i.to ?? RIGHT)).row().cells];
  const mine = isGoalId(i.taskId) ? Object.values(i.tree.tasks).filter((t) => t.goal === i.taskId) : [];
  if (mine.length === 0) return [said(NOTHING)];
  return [said(`${i.taskId} runs no worker of its own: its tasks do the work`), ...mine.map((t) => said(`#${t.taskId} ${taskWord(t)} · ${titleOf(t.taskId, { tasks: i.tree.tasks, goals: i.names }) || t.brief}`))];
};

/** A headless worker's pane: its timeline, live end last, and **the living row apart from it** — the pane pins
 *  that row at its foot whatever the timeline is scrolled to (`cockpit-panes.ts` `living`), so the rows are
 *  what scrolls and the heartbeat is what stays. `hits` is one entry per row, in step: what each row stands for
 *  to the pointer (slice #2), read off the very rows that were drawn (E35). */
export const streamPane = (i: StreamPane): { readonly rows: readonly (readonly Cell[])[]; readonly hits: readonly (RowHit | null)[]; readonly living: readonly Cell[]; /** `⎿  Next: …` under the living row, while the plan has a step to go on to (`pane-head.ts`). */ readonly next?: readonly Cell[]; /** The pictures placed on the rows (row 9), in step with them. */ readonly pictures: readonly (Placement | null)[] } => {
  const task = i.tree.tasks[i.taskId];
  // A goal is no task (task row 102): its pane never runs, whatever the tree has not heard of yet.
  const running = task === undefined ? !isGoalId(i.taskId) : task.state === 'running';
  // Paged back, the pane draws the stretch it is reading; its living row still says what the worker is doing now.
  const rows = rowsOf({ ...i, watched: pageShown(i.watched, i.taskId) }, { running });
  const next = running ? nextRow(i.watched.plans?.[i.taskId], i.to ?? RIGHT) : null;
  const living = statusRow({ ...i, rowSays: callInView(i, rows, next) });
  const card = rows.length === 0 ? cardOf(i) : [];
  // The card opens at its live end, as the timeline that replaces it does (the review of task #693): one `back`, one
  // wheel and one anchor across the handover, so a pane scrolled on the card is where it was when the first call lands.
  // Its news — the step under way, the acceptance lines — arrives at that end; where it fits, it is drawn from its top.
  if (card.length > 0) return { rows: card.map((r) => r.cells), hits: card.map(() => null), living, pictures: card.map(() => null) };
  if (rows.length === 0 && !running) {
    const empty = emptyRows(i);
    return { rows: empty, hits: empty.map(() => null), living, pictures: empty.map(() => null) };
  }
  return { ...drawnOf(rows, i), living, ...(next === null ? {} : { next }) };
};

/** **Whether the live line's call is drawn on a row the pane shows**, in its running words: its own row, or the live run of
 *  looking, which holds every look still out. Read off the drawn rows and the pane's window, so a call scrolled away, or
 *  folded into a line that says it as done, is still said by the live line. With no `next` step under
 *  the live line, the pane has that row back. */
const callInView = (i: StreamPane, rows: readonly Row[], next: ReturnType<typeof nextRow>): boolean => {
  const call = stepCall(i.watched, i.taskId, i.now, i.tree);
  if (call === null) return false;
  const at = rows.findIndex(({ hit }) => hit?.kind === 'call' && (hit.id === call.id || (hit.inline === true && hit.blink === true)));
  const shown = i.room === undefined ? rows.length : i.room + (next === null ? 1 : 0);
  const top = topOf({ total: rows.length, shown, back: i.back ?? 0 });
  return at >= top && at < top + shown;
};

/** The rows as the pane hands them on: their cells lit and on their grounds, a hit and a picture each, in step. */
const drawnOf = (rows: readonly Row[], i: StreamPane): { readonly rows: readonly (readonly Cell[])[]; readonly hits: readonly (RowHit | null)[]; readonly pictures: readonly (Placement | null)[] } =>
  ({ rows: rows.map((r) => grounded(r, lit(r, i), i.to ?? RIGHT)), hits: rows.map((r) => r.hit ?? null), pictures: rows.map((r) => r.picture ?? null) });

/** The pane's rows: its head, its timeline with the words being written, and the question it holds on — no head over
 *  a pane with nothing in it yet, which the start card stands for. */
const rowsOf = (i: StreamPane, o: { readonly running: boolean }): readonly Row[] => {
  // Read only by a layout that is not kept: every command in the timeline is parsed for its words.
  const calls = (): Stream['calls'] => liveStream({ ...i, askedOn: i.waiting !== null, details: i.details === true }).calls;
  const seen = reportedCalls(i);
  const task = i.tree.tasks[i.taskId];
  if (task !== undefined && FINISHED.has(task.state) && seen.length > 0) {
    const span = spanOf(task, i.now);
    const asks = askedOf(i, task);
    return keptLayout(seen, { key: [keyOf(i, o), span, asks].join(':'), task }, () => answeredRows(i, { seen, calls: calls(), task, span, asks }));
  }
  const timeline = [...timelineOf(i, seen, calls, o), ...progressRows(i, seen)];
  const words = writingRows(i, seen);
  const work = under(words.over > 0 ? [...timeline.slice(0, timeline.length - words.over), ...words.rows] : under(timeline, words.rows), asked(i));
  return work.length === 0 ? work : under(headOf(i), work);
};

/** The states a task's pane reads as its answer in: its worker has finished, one way or another (`pane-answer.ts`). */
const FINISHED: ReadonlySet<string> = new Set(['done', 'merged', 'failed']);

/** **A finished task, the reader's way** (the owner, 2026-10-22): the brief's band, the worker's answer as the done card,
 *  and its work folded to one line under it — opened by a press or `ctrl+o`, to the rows it showed while it ran. */
const answeredRows = (i: StreamPane, o: { readonly seen: readonly Seen[]; readonly calls: Stream['calls']; readonly task: TaskNode; readonly span: string; readonly asks: string }): readonly Row[] => {
  const to = i.to ?? RIGHT;
  const at = answerAt(o.seen, o.calls);
  const call = answerCall(o.seen, o.calls, at, { span: o.span, word: taskWord(o.task), taskId: i.taskId, open: opened(i, `answer:${i.taskId}:decisions`) });
  // A task that failed says why under its head: the task's own line (`task.failed`).
  const why = call.done !== undefined && o.task.state === 'failed' ? { done: { ...call.done, why: o.task.summary } } : {};
  const answer = callRows({ ...call, to, ...why });
  const seen = o.seen.filter((_, k) => k !== at);
  const open = opened(i, WORK);
  // Nothing done besides the answer is nothing to fold: a review's pane read `▸ 0 calls · 0m38s` over an empty fold.
  const line = seen.length === 0 ? [] : [workRow(seen, { open, files: (call.done?.report.changes.length ?? 0) === 0 })];
  const work = open ? joined(foldLooks(seen, streamBlocks(o.calls.filter((_, k) => k !== at), i.to), { taskId: i.taskId, details: i.details === true, folds: i.folds ?? {}, running: false, to })) : [];
  const brief = briefRows(o.asks, { taskId: i.taskId, open: i.folds?.[`${i.taskId}:brief`] === true, to });
  return under(under(brief, answer), under(line, work));
};

/** Whether a fold of the pane is open: as a press set it, else as `ctrl+o` has every fold. */
const opened = (i: StreamPane, key: string): boolean => i.folds?.[`${i.taskId}:${key}`] ?? i.details === true;

/** **The pane's head** (the design, 2026-10-22): what the worker was asked, on its band, and its plan as one row. */
const headOf = (i: StreamPane): readonly Row[] => {
  const task = i.tree.tasks[i.taskId];
  if (task === undefined || isGoalId(i.taskId)) return [];
  const to = i.to ?? RIGHT;
  const brief = briefRows(askedOf(i, task), { taskId: i.taskId, open: i.folds?.[`${i.taskId}:brief`] === true, to });
  const plan = planRow(i.watched.plans?.[i.taskId], to);
  return plan === null ? brief : under(brief, [plan]);
};

/** A row's own ground carried onto its cells across the pane — an edit's red and green lines (the design's diff), the
 *  brief's band — since the pane hands its rows on as cells. A row on the plain ground is left as it is. */
const grounded = (r: Row, cells: readonly Cell[], to: number): readonly Cell[] => {
  if (r.surface === 'base' || r.surface === 'none' || cells.some((cell) => cell.surface !== undefined)) return cells;
  const fill = Math.max(0, to - cells.reduce((n, cell) => n + widthOf(cell.text), 0));
  return [...cells, ...(fill === 0 ? [] : [p(' '.repeat(fill))])].map((cell) => ({ ...cell, surface: r.surface }));
};
