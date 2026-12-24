// The running client's state, in the screens' own vocabulary (§4a). The daemon sends a tree of tasks and
// workers; the screens take view models. This is the one place that translates, so a screen never learns what
// a task is and the tree never learns what a surface is.
import { workerFill } from '../usage.js';
import { contextBar, contextCells, GLYPHS } from './parts.js';
import { GLYPH } from '../../core/glyphs.js';
import { taskWord } from '../../core/words.js';
import type { Returned } from '../../core/check-mark.js';
import { clipWords } from '../paint/lay.js';
import { burn } from '../paint/meters.js';
import { c, p, type Cell } from '../paint/model.js';
import { clock, clockRunning, kOf, moneyOf, spendOf, usd } from '../paint/units.js';
import { breathing } from '../paint/living.js';
import type { Moment } from '../paint/moving.js';
import type { Flash } from '../../engine/motion.js';
import { lastWorkerOf, taskSpend, type Tree, type WorkerNode } from '../tree.js';
import { GROUP_GLYPH, GROUPS, type Group, type Task, type Tasks } from './tasks.js';

const DOING = 34;
/** A ready row's sub-note has the row to itself — no instrument on its right — so it says more before it clips. */
const HOLD = 64;
const BURN_LEVELS = 6;

const NAME_WORDS = 3;

/** A fact's short name: its first three words, which is how the screens refer to a constraint (S1, S3, S7). */
export const nameOf = (text: string): string => text.split(/\s+/u).slice(0, NAME_WORDS).join(' ');

/** Every task state has one group, and nothing lands anywhere by default. */
const BY_STATE: Readonly<Record<string, Group>> = {
  running: 'working',
  verifying: 'working',
  reviewing: 'working',
  queued: 'queued',
  blocked: 'queued',
  paused: 'queued',
  planned: 'queued',
  waiting: 'queued',
  done: 'ready',
  merged: 'done',
  failed: 'failed',
  killed: 'failed',
  dropped: 'failed',
};

/** A finished review is finished, not waiting to be taken: its branch is the verdict's, not the work's. */
export const groupOf = (o: { readonly state: string; readonly waiting: boolean; readonly review?: boolean }): Group => (o.waiting ? 'needs you' : o.state === 'done' && o.review === true ? 'done' : (BY_STATE[o.state] ?? 'done'));

/** Raw token counts to the ramp's levels: the shape of the burn, measured against this worker's own peak. */
export const levelsOf = (samples: readonly number[]): readonly number[] => {
  const peak = Math.max(1, ...samples);
  return samples.map((n) => Math.round((n / peak) * BURN_LEVELS));
};

export type LiveInput = {
  readonly tree: Tree;
  readonly waiting: ReadonlySet<string>;
  /** The tasks that have been told to stop and have not stopped yet — `Watched.stopping`, handed to every
   *  screen that draws a worker so the sidebar and the bar can never disagree about which rows those are (R7). */
  readonly stopping: ReadonlySet<string>;
  readonly now: number;
  readonly selected: string | null;
  readonly repo: string;
  readonly adapters: readonly string[];
  /** Motion is on: working glyphs turn and queued ones breathe with the clock (C5). */
  readonly alive?: boolean;
  /** Rows whose state just changed, lit for a frame or two (C3). */
  readonly flashes?: Readonly<Record<string, Flash>>;
};

/** The moment the live screens are drawn at, as the parts that move between frames read it (`paint/moving.ts`). */
export const momentOf = (live: Pick<LiveInput, 'now' | 'alive'>): Moment => ({ now: live.now, alive: live.alive === true });

/** The middle column: which model is on it and what it is burning, or why it has not started — and for a ready
 *  row, the branch the work waits on: the one fact that answers "where is it?" (the owner's empty folder). */
/** The reason a row wears, when its state is the reason: a failure in the state's ink, a refused gate (`◆ #12 …
 *  gate refused deps`, S4), the branch a finished row waits on. Null when the row's fact is its worker. */
/** A paused row's reason is the pause, in the ink a thing you press wears: its worker is gone, so the adapter
 *  and the burn this column draws for a live row are the last daemon's news (the drive's row 3). */
type RowState = { readonly state: string; readonly group: Group; readonly returned: Returned | null };
const reasonOf = ({ state, group, returned }: RowState, why: string, branch: string): readonly Cell[] | null => {
  if (state === 'paused') return [c('you', why === '' ? 'paused' : why)];
  if (group === 'ready' && branch !== '') return [c('t3', branch)];
  if (group === 'failed') return why === '' ? [] : [c('fail', why)];
  return returned === null ? null : [c(returned.once ? 'warn' : 'fail', why)];
};

const midOf = (w: WorkerNode | null, o: RowState, waitingWhy = '', branch = ''): readonly Cell[] => {
  const { group } = o;
  const reason = reasonOf(o, waitingWhy, branch);
  if (reason !== null) return reason;
  // The reason a row waits belongs on the row (AUDIT §2: thirteen minutes at `queued` with the reason printed
  // everywhere except here).
  if (w === null) return group === 'queued' ? [c('t4', waitingWhy === '' ? 'waiting for a worker' : waitingWhy)] : [];
  const samples = levelsOf(w.burn);
  const model: Cell[] = [c('t3', w.adapter)];
  return samples.length === 0 ? model : [...model, p(' '), c('meter', burn(samples))];
};

/** Elapsed and spend, right-aligned. A plan login reports no dollars, so the context it used stands in. The
 *  spend is the **task's**, every worker of it (`tree.ts taskSpend`, the drive's row 6): read off the last worker
 *  this column showed `$0.24` beside a task whose first leg had already spent `$0.78`. */
const rightOf = (i: LiveInput, taskId: string, w: WorkerNode | null): readonly Cell[] => {
  const task = i.tree.tasks[taskId];
  if (task !== undefined && task.startedAt !== 0 && task.endedAt === null) clockRunning(i.now - task.startedAt, i.now);
  const when = task === undefined || task.startedAt === 0 ? '' : clock((task.endedAt ?? i.now) - task.startedAt);
  return w === null ? [c('t4', `${when.padStart(BURN_LEVELS - 1)}      —`)] : [c('t2', `${when.padStart(BURN_LEVELS - 1)}  ${spendOf(taskSpend(i.tree, taskId)).padStart(BURN_LEVELS)}`)];
};

/** What it is doing now, with how full its window is — the sub-row under a working task. */
const subOf = (w: WorkerNode | null): Task['sub'] | undefined => {
  if (w?.state !== 'working') return undefined;
  const doing = w.now === '' ? (w.lastTool === '' ? w.reason : w.lastTool) : w.now;
  if (doing === '') return undefined;
  const fill = workerFill(w);
  return { text: clipWords(doing, DOING), right: [c('t3', 'context'), p(' '), ...(fill.share === null ? contextCells(fill, 't3') : contextBar(fill.share))] };
};

/** A finished branch held back by its disposition says why under its row — the ⇡ row's own sub-note (UITodo C);
 *  a working row says what it is doing. */
const subFor = (w: WorkerNode | null, group: Group, why: string): Task['sub'] | undefined => (group === 'ready' && why !== '' ? { text: clipWords(why, HOLD), right: [] } : subOf(w));

/** The row's stable facts, defaulted once: an id the tree does not know draws as a blank queued row. */
type Facts = { readonly state: string; readonly brief: string; readonly why: string; readonly branch: string; readonly review: boolean; readonly returned: Returned | null };
const NO_FACTS: Facts = { state: 'queued', brief: '', why: '', branch: '', review: false, returned: null };

/** A failed task's reason is its summary's first line — never a worker's story whole; every other row's reason is its last action. A paused row's two are
 *  the same sentence, written together (`tree.ts ended`, `whyRestored`), so it needs no rule of its own. */
const whyOf = (t: Tree['tasks'][string]): string => (t.state === 'failed' && t.lastAction === '' ? (t.summary.split('\n')[0] ?? '') : t.lastAction);

/** What a ready row names: its branch, and the branch it lands on where the daemon said it (task row 123). */
const waitsOn = (t: Tree['tasks'][string]): string => (t.branch === '' || t.landsOn === '' ? t.branch : `${t.branch} → ${t.landsOn}`);

const factsOf = (i: LiveInput, taskId: string): Facts => {
  const t = i.tree.tasks[taskId];
  // A stop, yours or Briefy's own (an early review no longer wanted), is not a failure (`words.ts taskWord`): it leaves the
  // red group, as it leaves the board (`board-waits.ts nothingOfYours`). 15 of Briefy's 20 stops of 2026-12-05 read red here.
  return t === undefined ? NO_FACTS : { state: taskWord(t), brief: t.brief.split('\n')[0] ?? '', why: whyOf(t), branch: waitsOn(t), review: t.reviewOf !== null, returned: t.returned?.said === t.lastAction ? t.returned : null };
};

const taskOf = (i: LiveInput, taskId: string): Task => {
  const facts = factsOf(i, taskId);
  const w = lastWorkerOf(i.tree, taskId);
  const group = groupOf({ state: facts.state, waiting: i.waiting.has(taskId), review: facts.review });
  const sub = subFor(w, group, facts.why);
  const row: Task = { id: taskId, brief: facts.brief, group, mid: midOf(w, { state: facts.state, group, returned: facts.returned }, clipWords(facts.why, DOING), facts.branch), right: rightOf(i, taskId, w) };
  return decorated(row, { sub, focused: i.selected === taskId, mark: markOf(i, taskId, group) });
};

/** What motion has to say about a row's mark this frame (UITodo C3, C5), or nothing. */
const markOf = (i: LiveInput, taskId: string, group: Group): Task['mark'] | undefined => {
  const flash = i.flashes?.[taskId];
  if (flash !== undefined) return { glyph: GROUP_GLYPH[group], ink: flash.ink };
  if (i.alive !== true) return undefined;
  return group === 'queued' ? { glyph: GLYPH.queued, ink: breathing(i.now) } : undefined;
};


/** The optional parts, added only when present: exact optional types want an absent key, not an undefined one. */
const decorated = (row: Task, o: { readonly sub: Task['sub'] | undefined; readonly focused: boolean; readonly mark: Task['mark'] | undefined }): Task => ({ ...row, ...(o.sub === undefined ? {} : { sub: o.sub }), ...(o.focused ? { focused: true } : {}), ...(o.mark === undefined ? {} : { mark: o.mark }) });

/** What this repo has spent today, as the header says it: dollars where a vendor gave them, tokens where not. */
const todayOf = (t: Tree): string => {
  const rows = Object.values(t.spend);
  const spent = rows.reduce((n, r) => n + r.costUsd, 0);
  const tokens = rows.reduce((n, r) => n + r.tokens, 0);
  return spent > 0 ? usd(spent) : kOf(tokens);
};

/** The tasks screen (S4), from what the daemon has told this client. */
/** How many rows a group shows on the default frame before it folds: a hundred running tasks are a `▸ 94 more`,
 *  not a hundred rows painted on every keypress (S4: needs-you first, the rest fold; e36's 48 ms frame). */
export const FOLD_AT = 6;

/** The same groups, each cut to `cap` rows with the count it folded in its note. `needs you` never folds. */
/** What a group cost, including the rows you cannot see. A fold hides work, and hidden work still spent time and
 *  money: without a total on the rule, folding a group quietly removed its cost from the screen, which is the
 *  one number a developer folds a group *because* they still want (the spec's own S4 draws `5m32s  $0.14` on a
 *  folded rule). Read off the same tree the rows are, so the total and the rows cannot disagree. */
const totalOf = (i: LiveInput, tasks: readonly Task[]): string => {
  const ms = tasks.reduce((n, t) => {
    const row = i.tree.tasks[t.id];
    return n + (row === undefined || row.startedAt === 0 ? 0 : (row.endedAt ?? i.now) - row.startedAt);
  }, 0);
  // Each task's whole cost, off the same reading the row's own right column takes (row 6).
  const spends = tasks.map((t) => taskSpend(i.tree, t.id));
  const money = moneyOf({ costUsd: spends.reduce((n, s) => n + s.costUsd, 0), estimateUsd: spends.reduce((n, s) => n + (s.estimateUsd ?? 0), 0), contextTokens: 0 });
  if (ms === 0 && money === '') return '';
  // The sum moves once a second for each span in it still running.
  const running = tasks.filter((t) => (i.tree.tasks[t.id]?.startedAt ?? 0) !== 0 && i.tree.tasks[t.id]?.endedAt === null).length;
  if (running > 0) clockRunning(ms, i.now, running);
  return `${clock(ms)}  ${money === '' ? '—' : money}`;
};

export const foldGroups = (v: Tasks, cap: number, i?: LiveInput): Tasks => ({
  ...v,
  groups: v.groups.map((g) => {
    if (g.group === 'needs you' || g.tasks.length <= cap) return g;
    const folded = g.tasks.length - cap;
    return {
      ...g,
      tasks: g.tasks.slice(0, cap),
      note: [c('t4', GLYPHS.fold), p(' '), c('t3', `${String(folded)} more`)],
      // The whole group's total, not the visible slice's: the point of the number is what the fold hid.
      right: i === undefined ? g.right : totalOf(i, g.tasks),
    };
  }),
});

export const liveTasks = (i: LiveInput): Tasks => {
  const tasks = i.tree.order.map((id) => taskOf(i, id));
  return {
    repo: i.repo,
    slots: { busy: i.tree.wip.taken, of: i.tree.wip.limit },
    // Review places are drawn only while one is taken or waited for: an idle lane says nothing.
    ...(i.tree.reviews.taken + i.tree.reviews.waiting === 0 ? {} : { reviews: { busy: i.tree.reviews.taken, of: i.tree.reviews.limit } }),
    today: todayOf(i.tree),
    groups: GROUPS.map((group) => ({ group, note: [], right: '', tasks: tasks.filter((t) => t.group === group) })).filter((g) => g.tasks.length > 0),
  };
};

