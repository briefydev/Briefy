// The worker pane's quiet footer: what the worker is doing, elapsed time and measured spend, with one living glyph.
// What it is doing is its timeline's own words for it — thinking, a call whose row is out of view, writing — never narration
// made up here; its words stay in its transcript and sidebar. Motion-off freezes the glyph, and hovering a call still
// discloses its why.
import { workerFill } from '../usage.js';
import type { Flash } from '../../engine/motion.js';
import { build, cellsWide, clipWords } from '../paint/lay.js';
import { LEAD_SWEEP, movingClock, movingSpan, movingStar, sweptCells, type Moment } from '../paint/moving.js';
import { c, p, type Cell, type Ink } from '../paint/model.js';
import { clock, duration, shortClock, spanOf, spanStart, spendCells } from '../paint/units.js';
import { lastWorkerOf, taskSpend, type TaskNode, type Tree, type WorkerNode } from '../tree.js';
import { taskWord } from '../../core/words.js';
import { isGoalId } from '../../core/goal.js';
import { doingRow } from './chat.js';
import type { Seen, Watched } from './live-worker.js';
import { heardSince, QUIET_AMBER_MS, quietFor, quietRedFor, stepLine, stepSince } from './live-fact.js';
import { streamingCells } from '../thinking.js';
import { contextCells, GLYPHS, RIGHT, rightAt } from './parts.js';
import { titleOf, type Titles } from '../work-title.js';

export type StatusInput = {
  readonly tree: Tree;
  readonly taskId: string;
  /** The retained asks, also used by the board and chat to title planned work. */
  readonly names?: Titles['goals'];
  readonly watched: Watched;
  readonly now: number;
  /** What this worker is holding on, when a card of its own is open (§6). */
  readonly waiting: string | null;
  /** Motion is off — a screen reader, an ASCII locale, `/motion` — so the glyph stands still. */
  readonly still: boolean;
  readonly to?: number;
  /** The flashes this frame (C3): the same map the sidebar's mark reads (`live.ts` `markOf`), so the ended row
   *  and the mark light together and go out together (R7) — and, keyed `task:call`, the row a press just folded
   *  (slice #2, the critic's press acknowledgement). */
  readonly flashes?: Readonly<Record<string, Flash>>;
  /** The chord that interrupts this worker, on the pane that has the keys; '' elsewhere. */
  readonly hint?: string;
  /** The call the pointer rests on (T18 row 4): the row says its *why* — the sentence that led to it, how long
   *  it took, when in the run it was — in place of what the worker is doing now. */
  readonly hovered?: Seen;
  /** The row of the call the worker waits on is in view above this line, and says it: the line keeps what it alone knows. */
  readonly rowSays?: boolean;
};

/** The word a worker that is not working any more wears, in its own ink — `stopped` for a stop you made, as its row says
 *  it (T66 row 2): the pane said `failed` under one (task row 113). */
const ENDED: Readonly<Record<string, string>> = { done: 'done', merged: 'merged', failed: 'failed', stopped: 'stopped', closed: 'closed' };
/** The live line's glyph and the space after it. */
const GLYPH_CELLS = 2;
/** The ` (` and `)` what it has cost stands in, beside the step's words. */
const BRACKET_CELLS = 3;
/** The air the context bar keeps from the row it rides: three columns, the hint bar's own gap between chords. */
const AIR = 3;

/** `context ▰▱▱▱▱▱▱▱ 18%` at the row's right end, in the room a pane has beyond the page's margin. */
const withContext = (cells: readonly Cell[], w: WorkerNode, to: number): readonly Cell[] => {
  const bar = [c('t3', 'context'), p(' '), ...contextCells(workerFill(w), 't2')];
  if (to <= RIGHT || cellsWide(cells) + AIR + cellsWide(bar) > to) return cells;
  return rightAt(build('base').putAll(cells), bar, 'base', to).cells;
};

/** **The live line** (the owner, 2026-10-22: "looks dead"; the reference CLIs' own): the turning glyph, the step
 *  happening now as words that read — `Running rules-files.test.ts…`, `Thinking…`, `Writing…` — bright, and what it has
 *  cost so far dim beside it, `(1m11s · 46k)`; the context gauge at the right end. A card keeps its needs-you row. The
 *  call's own row in view says the step already (`rowSays`), so the line is then its clock and its cost alone. The
 *  flat burn line and the menu's hint said nothing that moved, and are gone from it: the sidebar's row keeps the burn. */
const workingRow = (i: StatusInput): readonly Cell[] => {
  const to = i.to ?? RIGHT;
  if (i.waiting !== null) return doingRow({ kind: 'waiting', note: i.waiting, elapsed: spanOf(i.tree.tasks[i.taskId], i.now) || clock(0) }, { hint: '', to }).cells;
  const at: Moment = { now: i.now, alive: !i.still };
  const w = lastWorkerOf(i.tree, i.taskId);
  const drift = quietInk(quietFor(i), w);
  const cost = costOf(i, at);
  const line = build('base').cell(movingStar(drift ?? 'accent', at)).put('plain', ' ');
  if (i.rowSays === true) line.putAll(cost);
  else line.putAll(stepCells(i, at, { drift, room: to - GLYPH_CELLS - BRACKET_CELLS - cellsWide(cost) })).put('t4', ' (').putAll(cost).put('t4', ')');
  const row = line.row().cells;
  return w === null ? row : withContext(row, w, to);
};

/** The step's words. A narrow pane keeps the clock and the cost whole and gives them the `room` that is left. */
const stepCells = (i: StatusInput, at: Moment, o: { readonly drift: Ink | null; readonly room: number }): readonly Cell[] => {
  const step = clipWords(stepLine(i.watched, i.taskId, i.now, i.tree), Math.max(1, o.room));
  // The step under the sweeping light the chat's row wears (R7; the owner, 2026-10-23: the star alone "lagging" through
  // its rests) — still, in the silence's ink, once the worker has gone quiet.
  return o.drift === null ? sweptCells(c('t1', step), LEAD_SWEEP, at) : [c(o.drift, step)];
};

/** What it has cost so far, dim: its clock running between frames, what streams, the spend, and how long it
 *  has been quiet once silence means something. */
const costOf = (i: StatusInput, at: Moment): readonly Cell[] => {
  const w = lastWorkerOf(i.tree, i.taskId);
  const spend = w === null ? [] : spendCells(taskSpend(i.tree, i.taskId));
  const quiet = quietFor(i);
  const drift = quietInk(quiet, w);
  const meta = build('base').putAll(clocksOf(i, at));
  const streaming = streamingOf(i, at);
  if (streaming.length > 0) meta.put('t4', ' · ').putAll(streaming);
  if (spend.length > 0) meta.put('t4', ' · ').putAll(spend);
  if (drift !== null) meta.put('t4', ' · ').put(drift, `quiet ${shortClock(quiet)}`);
  return meta.row().cells;
};

/** **The step's own clock, then the task's, named**: the task's alone beside `Thinking…` read as a thought of 24
 *  minutes where the thought was seconds old. The task's stands alone for its first minute, where the two hardly differ;
 *  where the call's row above has the call's own clock, the task's is named here too. */
const clocksOf = (i: StatusInput, at: Moment): readonly Cell[] => {
  const task = i.tree.tasks[i.taskId];
  const whole = movingSpan('t4', task, at);
  const began = spanStart(task);
  const named = c('t4', ' in all');
  if (i.rowSays === true) return [whole, named];
  const since = began === null || i.now - began < MS_PER_MIN ? null : stepSince(i.watched, i.taskId, i.now, i.tree);
  return since === null ? [whole] : [movingClock('t4', { from: Math.max(since, began ?? since), short: true }, at), c('t4', ' · '), whole, named];
};
const MS_PER_MIN = 60_000;

/** What streams now, as the chat's row says it (`thinking.ts streamingCells`): the lines of the call being written, or
 *  the open thought's estimate counting up — none once its estimates stopped coming. */
const streamingOf = (i: StatusInput, at: Moment): readonly Cell[] => {
  const thinking = i.watched.thinking?.[i.taskId] ?? null;
  const quiet = thinking !== null && heardSince(thinking.heard, i.now) !== null;
  return streamingCells({ thinking, lines: i.watched.calling?.[i.taskId]?.lines ?? 0, quiet, ...at }, 't4');
};

/** **A finished task whose merge waits in the merge queue** (`tree.ts inQueue`): Briefy's own work still under way, so the
 *  live row and its clock since the merge was queued — never the settled `done` line while the suite runs with it. */
const queueRow = (i: StatusInput, since: number): readonly Cell[] => {
  const alive = !i.still;
  const words = sweptCells(c('t1', IN_QUEUE), LEAD_SWEEP, { now: i.now, alive });
  return build('base').cell(movingStar('accent', { now: i.now, alive })).put('plain', ' ').putAll(words).put('t4', ' (').cell(movingClock('t4', { from: since }, { now: i.now, alive })).put('t4', ')').row().cells;
};
const IN_QUEUE = 'In the merge queue…';

/** **Silence is visible** (the design, 2026-10-22; the reference CLI fades its spinner toward red when no token comes):
 *  the glyph and the step go amber after half a minute of nothing, red past a minute — none while it is heard. */
const quietInk = (ms: number, w: WorkerNode | null): Ink | null => (ms >= quietRedFor(w?.adapter ?? '') ? 'fail' : ms >= QUIET_AMBER_MS ? 'warn' : null);

/** A worker that has stopped: the state, how long it took, and what it spent. The flash lifts the whole row,
 *  the same flash the sidebar's mark wears (R7). */
const endedRow = (i: StatusInput, state: string, elapsed: string): readonly Cell[] => {
  const w = lastWorkerOf(i.tree, i.taskId);
  const ink = (own: Ink): Ink => i.flashes?.[i.taskId]?.ink ?? own;
  // `done · 3m34s · $1.03` — the task's whole bill, which is what the sentence claims to be about (row 6). Nothing
  // measured, nothing said: `done · 0m04s ·` ended on a dot with nothing after it (task row 107).
  const spend = w === null ? [] : spendCells(taskSpend(i.tree, i.taskId));
  const b = build('base').put(ink('t3'), ENDED[state] ?? state).put('plain', ' ').put(ink('t4'), `· ${elapsed}`);
  if (spend.length > 0) b.put('plain', ' ').put(ink('t4'), '· ');
  for (const cell of spend) b.put(ink(cell.ink), cell.text);
  return b.row().cells;
};

/** A planned work pane has no worker of its own: say its title and where its tasks stand. **Its own tasks**, as the
 *  goal's report counts them (`harness/goals.ts report`, `mine`): a review of one is the loop's, never work asked for —
 *  counted, the tab said "9 done" where the chat's news of the same goal said "3 done" (the sixth walk, 2026-11-29). */
const goalRow = (i: StatusInput): readonly Cell[] => {
  const states = Object.values(i.tree.tasks).filter((t) => t.goal === i.taskId && t.reviewOf === null).map((t) => t.state);
  const counts = [...new Set(states)].map((s) => `${String(states.filter((x) => x === s).length)} ${ENDED[s] ?? s}`);
  const title = titleOf(i.taskId, { tasks: i.tree.tasks, goals: i.names }) || 'planned work';
  return build('base').put('t3', title).put('t4', counts.length === 0 ? '' : ` · ${counts.join(' · ')}`).row().cells;
};

/** A task that has not started: what holds it, as its row says (P14) — never a clock and a spend it has not got. */
const queuedRow = (lastAction: string): readonly Cell[] => build('base').put('t3', lastAction === '' ? 'waiting for a slot' : lastAction).row().cells;

/** **A task whose worker is gone and that carries on when you say so** (the drive's row 3). The pane drew a live
 *  spinner over it for four and a half minutes — `⣽ thinking 4m36s` — because the tree still held the worker the
 *  replay had started and nothing had said the task was paused. The row says the pause in the words the row
 *  itself carries (`core/words.ts pausedLine`: `paused by a restart — /resume 4`), and how long the work ran
 *  before it stopped; the `/resume` in it is the whole point, so it wears the ink a thing you press wears. */
const pausedRow = (why: string, elapsed: string): readonly Cell[] => {
  // `‖` opens it, as the design's paused line does: the stop is the one thing it says first.
  const b = build('base').put('t3', `${PAUSED_MARK} `).put('you', why === '' ? 'paused' : why);
  return b.put('plain', ' ').put('t4', `· ${elapsed}`).row().cells;
};
const PAUSED_MARK = '‖';

/** The *why* of the call under the pointer (row 4): `⏺ read src/a.ts · why: <the sentence before it> · 0.4s ·
 *  at 0m12s`. The sentence is the worker's own last words before the call — the brief's first line where it
 *  said nothing yet — because what it said is the nearest thing to why it did it; the cost is the leg's, not
 *  the call's, so the row says the two times it knows and no number it does not. */
/** The words of the why, on a row that already carries the call, its duration and the clock. */
const WHY = 60;

/** The why of a call: the worker's own last words before it, or the brief's first line where it had said
 *  nothing yet. The note holds that prose whole now (row 8) and this is one row, so the words it opens with
 *  are the why. */
const whyOf = (i: StatusInput, s: Seen, calls: readonly Seen[]): string => {
  const said = calls.slice(0, calls.indexOf(s)).findLast((seen) => seen.verb === '')?.subject ?? '';
  const words = said === '' ? (i.tree.tasks[i.taskId]?.brief.split('\n')[0] ?? '') : said;
  return clipWords(words.replace(/\s+/gu, ' ').trim(), WHY);
};

const whyRow = (i: StatusInput, s: Seen): readonly Cell[] => {
  const calls = i.watched.calls[i.taskId] ?? [];
  const before = whyOf(i, s, calls);
  const started = i.tree.tasks[i.taskId]?.startedAt ?? s.at;
  const b = build('base').put('t3', GLYPHS.tool).put('plain', ' ').put('t2', `${s.verb} ${s.subject}`.trim()).put('plain', ' ').put('t4', '· why: ').put('t3', before === '' ? '—' : before);
  if (s.gave !== undefined) b.put('plain', ' ').put('t4', `· ${duration(Math.max(0, s.gave.at - s.at))}`);
  b.put('plain', ' ').put('t4', `· at ${clock(Math.max(0, s.at - started))}`);
  return b.row().cells;
};

/** The pane's own last row — what the worker is doing now, what holds it, or how it ended, with the clock; and
 *  the why of the call the pointer rests on, while it does (row 4). */
export const statusRow = (i: StatusInput): readonly Cell[] => {
  if (i.hovered !== undefined) return whyRow(i, i.hovered);
  const task = i.tree.tasks[i.taskId];
  if (task === undefined && isGoalId(i.taskId)) return goalRow(i);
  if (task === undefined || task.state === 'running') return workingRow(i);
  return task.state === 'done' && task.inQueue > 0 ? queueRow(i, task.inQueue) : settledRow(i, task);
};

/** A task not at work now: paused, waiting for its slot, or ended — with its clock, where it has one. */
const settledRow = (i: StatusInput, task: TaskNode): readonly Cell[] => {
  const span = spanOf(task, i.now);
  const elapsed = span === '' ? clock(0) : span;
  if (task.state === 'paused') return pausedRow(task.lastAction, elapsed);
  return task.state === 'queued' ? queuedRow(task.lastAction) : endedRow(i, taskWord(task), elapsed);
};
