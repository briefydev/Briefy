// The crew half sorted by need, counted and filtered: the one arithmetic the workers half is drawn from, the hit test
// resolves against and the wheel is clamped by, so the three agree by construction.
//
// Need first: what waits on you, what went wrong, what is finished and wants a look, what is running, what is
// paused, what is doing nothing — and last what is over (closed, stopped, merged), folded into one row until you
// open it. Newest state change first within each tier.
import { build, takeCells } from '../paint/lay.js';
import { groundOf, inkOf } from '../theme.js';
import { bold, c, p, type Cell, type Row, type Surface } from '../paint/model.js';
import type { Sidebar, State, Worker } from './cockpit-sidebar.js';
import type { Command, Ui } from '../keymap.js';
import type { Windowed } from './scroll.js'; import type { CliTask } from '../../core/chat-work.js';

/** What a count in the workers header stands for, and what a click on it keeps in the list. Settled has no count there:
 *  its fold row at the foot of the list is its count and its control. */
export type CrewFilter = 'asking' | 'working' | 'idle' | 'done' | 'failed';
/** The header's counts, left to right — the order they give way in from the right on a narrow sidebar. */
export const CREW_FILTERS: readonly CrewFilter[] = ['working', 'asking', 'idle', 'done', 'failed'];

const SETTLED_TIER = 6;
/** How much a row needs you, smallest first. */
const TIER: Readonly<Record<State, number>> = { blocked: 0, failed: 1, done: 2, working: 3, starting: 3, stopping: 3, paused: 4, idle: 5, unknown: 5, closed: SETTLED_TIER, stopped: SETTLED_TIER, merged: SETTLED_TIER };

/** A row that is over: nothing runs and nothing waits on you. */
export const isSettled = (s: State): boolean => TIER[s] === SETTLED_TIER;

const MEMBERS: Readonly<Record<CrewFilter, (s: State) => boolean>> = {
  // A worker that asked you something is what herdr means by blocked (`crew.ts WORKER_STATE`).
  asking: (s) => s === 'blocked',
  working: (s) => s === 'working' || s === 'starting' || s === 'stopping',
  idle: (s) => s === 'idle',
  done: (s) => s === 'done',
  failed: (s) => s === 'failed',
};

const inFilter = (s: State, f: CrewFilter): boolean => MEMBERS[f](s);

export type CrewCounts = Readonly<Record<CrewFilter, number>>;

export const crewCounts = (states: readonly State[]): CrewCounts => {
  const n = (f: CrewFilter): number => states.filter((s) => inFilter(s, f)).length;
  return { idle: n('idle'), asking: n('asking'), working: n('working'), done: n('done'), failed: n('failed') };
};

/** What one row is ranked by: its state, when that state last changed, and its task id to break a tie. */
export type Ranked = { readonly state: State; readonly at: number; readonly id: string };

/** Tier first, then the newest change, then the task id as a number — so two rows changed in the same millisecond
 *  still come out in one order every frame. */
export const byNeed = (a: Ranked, b: Ranked): number => TIER[a.state] - TIER[b.state] || b.at - a.at || Number(a.id) - Number(b.id) || a.id.localeCompare(b.id);

/** The settled rows a fold stands for, and whether it is open. */
export type Fold = { readonly open: boolean; readonly states: readonly State[] };

/** The rows a client is shown, out of every row, sorted by need (`at` is when a task's row last changed state):
 *  a filter keeps its own rows, and with none the settled rows fold into one row that
 *  opens on a click. The counts are always the whole crew's, so a count never moves because of the filter it set. */
export const crewShape = <W extends { readonly state: State; readonly taskId?: string }>(
  rows: readonly W[],
  o: { readonly filter: CrewFilter | null; readonly open: boolean; readonly at: (taskId: string) => number },
): { readonly workers: readonly W[]; readonly counts: CrewCounts; readonly fold?: Fold; readonly filter?: CrewFilter } => {
  const ranked = rows.map((w) => ({ w, r: { state: w.state, at: o.at(w.taskId ?? ''), id: w.taskId ?? '' } }));
  const sorted = ranked.sort((a, b) => byNeed(a.r, b.r)).map(({ w }) => w);
  const counts = crewCounts(sorted.map((w) => w.state));
  const filter = o.filter;
  if (filter !== null) return { workers: sorted.filter((w) => inFilter(w.state, filter)), counts, filter };
  const active = sorted.filter((w) => !isSettled(w.state));
  const over = sorted.filter((w) => isSettled(w.state));
  if (over.length === 0) return { workers: active, counts };
  return { workers: o.open ? [...active, ...over] : active, fold: { open: o.open, states: over.map((w) => w.state) }, counts };
};

/** One entry of the workers half: a worker and its index in `Sidebar.workers`, the fold, or the line a filter
 *  with nothing in it says. */
export type CrewEntry = { readonly kind: 'worker'; readonly index: number; readonly worker: Worker } | { readonly kind: 'fold'; readonly fold: Fold } | { readonly kind: 'empty'; readonly filter: CrewFilter } | { readonly kind: 'cli'; readonly tasks: readonly CliTask[] };

type Crew = Pick<Sidebar, 'workers' | 'fold' | 'filter' | 'cli'>;

/** The chat CLI's background work, where the filter shows it: under All and working, and there only while it runs. */
const cliOf = (v: Crew, filter: CrewFilter | null): readonly CliTask[] | null =>
  v.cli !== undefined && v.cli.length > 0 && (filter === null || filter === 'working') ? v.cli : null;

/** The workers half's entries in drawn order: the active workers, the chat CLI's work, the fold, and the settled workers
 *  under it while it is open. The CLI's work comes after every active worker, so it never takes a worker's place in
 *  view; with none, it stands in the place of `none working`. */
const entriesOf = (v: Crew): Windowed<CrewEntry> => {
  const filter = v.filter ?? null, tasks = cliOf(v, filter);
  if (filter !== null && v.workers.length === 0 && tasks === null) return [{ kind: 'empty' as const, filter }];
  const fold = v.fold ?? null;
  const active = Math.max(0, v.workers.length - (fold?.open === true ? fold.states.length : 0));
  const marks: readonly CrewEntry[] = [...(tasks === null ? [] : [{ kind: 'cli' as const, tasks }]), ...(fold === null ? [] : [{ kind: 'fold' as const, fold }])];
  const length = v.workers.length + marks.length;
  const at = (i: number): CrewEntry | undefined => {
    if (i >= active && i < active + marks.length) return marks[i - active];
    const index = i - (i >= active ? marks.length : 0);
    const worker = v.workers[index];
    return worker === undefined ? undefined : { kind: 'worker', index, worker };
  };
  return { length, slice: (from, to) => {
    const rows: CrewEntry[] = [];
    for (let i = Math.max(0, from); i < Math.min(length, to); i += 1) {
      const row = at(i);
      if (row !== undefined) rows.push(row);
    }
    return rows;
  } };
};

const entryReadings = new WeakMap<Crew['workers'], { readonly fold: Crew['fold']; readonly filter: Crew['filter']; readonly cli: Crew['cli']; readonly rows: Windowed<CrewEntry> }>();
export const crewEntries = (v: Crew): Windowed<CrewEntry> => {
  const kept = entryReadings.get(v.workers);
  if (kept !== undefined && kept.fold === v.fold && kept.filter === v.filter && kept.cli === v.cli) return kept.rows;
  const rows = entriesOf(v);
  entryReadings.set(v.workers, { fold: v.fold, filter: v.filter, cli: v.cli, rows });
  return rows;
};

export const crewEntryAt = (v: Crew, i: number): CrewEntry | null => crewEntries(v).slice(i, i + 1)[0] ?? null;

/** The counts a sidebar carries, or the ones its rows add up to where a caller gave none. */
export const countsOf = (v: Pick<Sidebar, 'workers' | 'fold' | 'counts'>): CrewCounts => {
  if (v.counts !== undefined) return v.counts;
  const folded = v.fold === undefined || v.fold.open ? [] : v.fold.states;
  return crewCounts([...v.workers.map((w) => w.state), ...folded]);
};

/** One text control; drawing and pointer input share its bounds. */
export const BAR_COLUMN = 1;
const FILTER_START = ' workers '.length;
const FILTER_ARROW = ' ▾';
export const FILTER_LABELS: Readonly<Record<CrewFilter, string>> = { working: 'Working', asking: 'Needs input', idle: 'Idle', done: 'Done', failed: 'Failed' };
export const FILTER_OPTIONS: readonly (CrewFilter | null)[] = [...CREW_FILTERS, null];
export type CountSpan = { readonly filter: CrewFilter | null; readonly from: number; readonly w: number; readonly text: string };
export const countSpans = (width: number, counts: CrewCounts, filter: CrewFilter | null): readonly CountSpan[] => {
  const label = filter === null ? 'All' : FILTER_LABELS[filter];
  const count = filter === null ? '' : ` ${String(counts[filter])}`;
  const room = Math.max(0, width - BAR_COLUMN - FILTER_START);
  const full = `${label}${count}${FILTER_ARROW}`;
  const text = full.length <= room ? full : `${takeCells(label, Math.max(0, room - FILTER_ARROW.length))}${FILTER_ARROW}`;
  return room <= FILTER_ARROW.length ? [] : [{ filter, from: width - BAR_COLUMN - text.length, w: text.length, text }];
};
export const crewHeader = (width: number, v: Pick<Sidebar, 'workers' | 'fold' | 'counts' | 'filter'>): Row => {
  const label = takeCells(' workers', width);
  const b = build(groundOf('sidebarBg')).cell(bold(c(inkOf('overlay0'), label)));
  const span = countSpans(width, countsOf(v), v.filter ?? null)[0];
  if (span === undefined) return b.pad(width - label.length).row();
  return b.pad(span.from - label.length).put(inkOf('subtext0'), span.text).pad(BAR_COLUMN).row();
};
/** Open the existing menu without changing the filter until selection. */
export const filterCommands = (ui: Partial<Pick<Ui, 'crewFilter'>>, at = { x: 9, y: 2 }): readonly Command[] => {
  const selected = ui.crewFilter === undefined ? 'working' : ui.crewFilter;
  return [{ type: 'patch', patch: { rowMenu: { kind: 'crewFilter', selected, ...at, at: FILTER_OPTIONS.indexOf(selected) } } }];
};

/** herdr insets every entry by a column; the block still bleeds to the edge, only the ink is inset. */
export const INSET = 1;
/** The second row starts under the name, not under the glyph. */
export const INDENT = 3;

/** A row of an entry, ground and all, cut to the width rather than wrapped. Both halves draw through it, the crew's
 *  own rows here as much as the repos and the workers in `cockpit-sidebar.ts`. */
export const line = (ground: Surface, cells: readonly Cell[], width: number): Row => {
  const b = build(ground);
  let used = 0;
  for (const cell of cells) {
    const room = width - used;
    if (room <= 0) break;
    const text = takeCells(cell.text, room);
    if (text === '') break;
    b.cell({ ...cell, text });
    used += text.length;
  }
  return build(ground).putAll(b.row().cells).pad(Math.max(0, width - used)).row();
};

/** The fold's mark: `▸` shut and `▾` open in the accent, as a repo's group toggle is, and how many it holds. */
export const foldCells = (f: Fold): readonly Cell[] => [c(inkOf('accent'), f.open ? '▾' : '▸'), c(inkOf('overlay0'), String(f.states.length))];

const PART_GAP = ' · ';
/** The fewest columns of a name worth drawing: cut shorter, `r · quiet 47m`, it reads as noise, not a name. */
const MIN_LEAD = 3;

const cellsWide = (cells: readonly Cell[]): number => cells.reduce((n, cell) => n + cell.text.length, 0);

/** Cells cut to `room` columns, and no gap left dangling at the end of what is kept. */
const cutCells = (cells: readonly Cell[], room: number): readonly Cell[] => {
  const out: Cell[] = [];
  for (const cell of cells) {
    const text = takeCells(cell.text, room - cellsWide(out));
    if (text === '') break;
    out.push({ ...cell, text });
  }
  // A lead cut at a gap would leave it dangling before the one it is joined by.
  for (let last = out.at(-1); last !== undefined; last = out.at(-1)) {
    let text = last.text;
    while (text.endsWith(' ') || text.endsWith('·')) text = text.slice(0, -1);
    if (text === last.text) break;
    if (text !== '') { out[out.length - 1] = { ...last, text }; break; }
    out.pop();
  }
  return out;
};

/** The gap and the part after it: what `fitParts` keeps whole at a row's end. */
const TAIL = 2;

/** **A worker's row, its parts joined by ` · `, cut to `room`**: its last part kept whole and only the lead before it
 *  cut, so a long name gives way and the last part never does (S166); the last part alone where too little of the lead
 *  is left. On the first row the last part is the task's number — `linkbox2 · 1` read for #10, #11 and #12 when the
 *  row was cut from its right like any text (walk 2, 2026-11-28) — and on the second the age. `parts` ends on the gap
 *  and the last part, each a cell of its own ink. */
export const fitParts = (parts: readonly Cell[], room: number): readonly Cell[] => {
  const last = parts.at(-1);
  if (last === undefined || parts.length <= TAIL || cellsWide(parts) <= room) return parts;
  const lead = cutCells(parts.slice(0, -TAIL), room - last.text.length - PART_GAP.length - CUT.length);
  return cellsWide(lead) < MIN_LEAD ? [last] : [...markedCut(lead), ...parts.slice(-TAIL)];
};

/** **A cut lead says it was cut** (walk 3, 2026-11-28: `linkbox · 10` for linkbox3, on a machine where another project is
 *  named linkbox): its last kept cell ends on `…`, so a shortened name never reads as another whole one. */
const CUT = '…';
const markedCut = (lead: readonly Cell[]): readonly Cell[] => {
  const end = lead.at(-1);
  return end === undefined ? lead : [...lead.slice(0, -1), { ...end, text: `${end.text}${CUT}` }];
};

/** A worker's second row, `raw-openai · quiet 298m`, cut to `room` the way `fitParts` cuts the first: the age kept
 *  whole, the lead before it cut. */
export const fitLabel = (label: string, room: number): string => {
  const at = label.lastIndexOf(PART_GAP);
  const parts = at === -1 ? [p(label)] : [p(label.slice(0, at)), p(PART_GAP), p(label.slice(at + PART_GAP.length))];
  return takeCells(fitParts(parts, room).map((cell) => cell.text).join(''), room);
};

/** What the settled rows ended on, `2 merged · 1 closed`, every part of it, or null where it does not fit `room`
 *  whole: a part cut in half, one left off, or a `+N` for the rest would read as counts that do not add up. */
export const endedIn = (states: readonly State[], words: Readonly<Record<State, string>>, room: number): string | null => {
  const text = [...new Set(states)].map((s) => `${String(states.filter((t) => t === s).length)} ${words[s]}`).join(PART_GAP);
  return text.length <= room ? text : null;
};

/** What the fold's second row says where it does not say what they ended on, longest first: it is always true of
 *  a settled row, and never repeats the rows an open fold lists under it. */
const AT_REST = ['nothing waits on you', 'nothing waits'] as const;

/** The fold's second row: shut, what the rows ended on (`endedIn`) where it fits whole; open — the rows say it
 *  themselves, under it — or where it does not fit, that none of them waits on you. Never blank: a second row left
 *  blank reads as a half-drawn entry. */
const foldDetail = (f: Fold, words: Readonly<Record<State, string>>, room: number): string =>
  (f.open ? null : endedIn(f.states, words, room)) ?? AT_REST.find((t) => t.length <= room) ?? '';

/** The fold, as an entry of the half: `▸ 3 settled`, its name where a worker's is, and under it `foldDetail` in
 *  each state's own word (`words`, the sidebar's one table of them), clear of the bar column. Quiet on both rows:
 *  nothing in it waits on you. */
export const foldRows = (f: Fold, width: number, words: Readonly<Record<State, string>>): readonly Row[] => {
  const ground = groundOf('sidebarBg');
  const [mark] = foldCells(f);
  return [
    line(ground, [c('plain', ' '.repeat(INSET)), ...(mark === undefined ? [] : [mark]), c('plain', ' '), c(inkOf('overlay0'), `${String(f.states.length)} settled`)], width),
    line(ground, [c('plain', ' '.repeat(INDENT)), c(inkOf('overlay0'), foldDetail(f, words, width - BAR_COLUMN - INDENT))], width),
  ];
};

/** Short enough for the narrowest sidebar (`layout.ts MIN_WIDTH`) to hold whole, clear of the bar column. */
const EMPTY_WORD: Readonly<Record<CrewFilter, string>> = { asking: 'none asking', working: 'none working', idle: 'none idle', done: 'none done', failed: 'none failed' };
/** How to see the workers the filter hides: the `▾` on the header row above opens the filter, whose last choice is All.
 *  It read `esc clears`, which said neither what it cleared nor that Esc does so only once the workers have the keys
 *  (`keymap-escape.ts`) — on the first open it did nothing (the first-time walk, 2026-11-28). Longest first. */
const EMPTY_HINT = ['click ▾ to see all', '▾ to see all'] as const;

/** What a filter with nothing in it says, in the entry's two rows, so the half never reads as blank or broken. */
export const emptyRows = (f: CrewFilter, width: number): readonly Row[] => {
  const ground = groundOf('sidebarBg');
  const hint = EMPTY_HINT.find((t) => t.length <= width - BAR_COLUMN - INDENT) ?? EMPTY_HINT[1];
  return [line(ground, [c('plain', ' '.repeat(INDENT)), c(inkOf('subtext0'), EMPTY_WORD[f])], width), line(ground, [c('plain', ' '.repeat(INDENT)), c(inkOf('overlay0'), hint)], width)];
};
