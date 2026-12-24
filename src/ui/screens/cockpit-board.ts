// The board's five fixed lanes as one list, cut to the viewport before resolving rows. A lane is its title followed
// directly by its rows; only lanes have a blank between them. One window scrolls the whole list; the existing pointer
// hits, caches and moving cells remain the same reading for drawing and scrolling.
import { between } from '../paint/lay.js';
import { c, p, widthOf, type Cell, type RowHit } from '../paint/model.js';
import { clockDue } from '../paint/living.js';
import { paneRoom, windowInto, type Pane } from './cockpit-panes.js';
import { clampBack, type Room } from './scroll.js';
import { litRow, type Board, type BoardRow } from './board-model.js';
import { inspectedIn } from './board-view.js';
import { GAP, HEAD, MARKED_FLOOR, headHit, headLine, sectionsOf, type Section } from './board-lanes.js';
import { boardIndex, landedAfter } from './board-index.js';
import { boardTabs, retainedBoardPane } from './board-tabs.js';
import type { Rect } from './layout.js';
import { boardRowCells } from './board-cells.js';
import { bandCells } from '../paint/band.js';
import { boardFoot, inspectorActionAt, inspectorLines, inspectorRows, peekLines, type InspectorShape } from './board-inspector.js';
import { detailsHit } from './board-details.js';
import { boardTaskRoom, boardTaskRows, wholeChanges, wholeChangesPane } from './board-task-pane.js';
import { diffDocIn, diffPane, diffSlideIn } from './cockpit.js';
import { codeCols } from './edit-diff.js';

/** The board's id as a region: the one `BOARD_PANE` names in the tree's model. */
const BOARD_ID = 'board';

type Line = readonly Cell[];

const counts = new Intl.NumberFormat('en-US');

/** A mark and the space after it: where an id starts, and where an empty section's words start. */
const MARK_COLS = 2;
/** Under this the word column is given up, and the task keeps what is left. */
const WORD_FLOOR = 50;
const SIDES = 2;

const blank: Line = [];

type Grid = { readonly w: number; readonly idW: number; readonly wordW: number; readonly look: Board['look']; readonly lookKey: string; readonly fresh: number; readonly marked: ReadonlySet<string> };
const noMarks: ReadonlySet<string> = new Set();
const marks = new WeakMap<readonly string[], ReadonlySet<string>>();
const marksOf = (b: Board): ReadonlySet<string> => {
  const keys = b.view?.marked;
  if (keys === undefined) return noMarks;
  const kept = marks.get(keys) ?? new Set(keys);
  marks.set(keys, kept);
  return kept;
};
const gridOf = (b: Board, w: number): Grid => {
  const rows = b.rows;
  const size = boardIndex(rows);
  return { w, idW: size.idW, wordW: w < WORD_FLOOR ? 0 : size.wordW, look: b.look, lookKey: `${b.look?.theme ?? ''}:${b.look?.depth ?? ''}`, fresh: landedAfter(rows, b.seen), marked: marksOf(b) };
};

const rowLine = (r: BoardRow, g: Grid, o: { readonly lit: boolean }): Line => {
  const cells = boardRowCells(g.marked.has(r.key) ? { ...r, mark: c('accent', '■') } : r, g.w, { selected: o.lit });
  return o.lit ? bandCells(cells, g.w, 'pick', g.look) : cells;
};

/** A fixed-height list's addresses, before any row is laid out. Scroll-room queries read only these scalars. */
type Listed = { readonly rows: Board['rows']; readonly sections: readonly Section[]; readonly total: number; readonly lit: number; readonly key: string | null; readonly grid: Grid };
const rowLines = new WeakMap<BoardRow, { readonly grid: Grid; readonly lit: boolean; readonly marked: boolean; readonly line: Line }>();
const resolved = (r: BoardRow, g: Grid, o: { readonly selected: boolean }): BoardRow => r.read?.({ width: g.w, id: g.idW, word: g.wordW, selected: o.selected }) ?? r;

const keptLine = (r: BoardRow, g: Grid, o: { readonly lit: boolean }): Line => {
  const kept = rowLines.get(r);
  if (kept?.lit === o.lit && kept.marked === g.marked.has(r.key) && kept.grid.w === g.w && kept.grid.idW === g.idW && kept.grid.wordW === g.wordW && kept.grid.lookKey === g.lookKey) return kept.line;
  const line = rowLine(r, g, o);
  rowLines.set(r, { grid: g, lit: o.lit, marked: g.marked.has(r.key), line });
  return line;
};

const selectedLine = (group: Section | undefined, offset: number | undefined): number =>
  group === undefined || offset === undefined ? 0 : group.from + (group.folded ? 0 : HEAD + offset);

const listOf = (b: Board, g: Grid): Listed => {
  const index = boardIndex(b.rows);
  const key = litRow(b)?.key ?? null;
  const location = index.positions.get(key ?? '');
  const section = location === undefined ? undefined : b.rows[location.pos]?.section;
  const sections = sectionsOf(b);
  const group = sections.find((s) => s.section === section);
  const lit = selectedLine(group, location?.offset);
  return { rows: b.rows, sections, total: Math.max(0, (sections.at(-1)?.end ?? GAP) - GAP), lit, key, grid: g };
};

const sectionAt = (l: Listed, at: number): Section | undefined => l.sections.find((s) => at >= s.from && at < s.end);
const rowAt = (l: Listed, at: number): BoardRow | undefined => {
  const s = sectionAt(l, at);
  const offset = at - (s?.from ?? 0) - HEAD;
  const pos = s?.folded === true ? undefined : s?.positions[offset];
  return offset < 0 || pos === undefined ? undefined : l.rows[pos];
};
const hitAt = (l: Listed, at: number): RowHit | null => {
  const r = rowAt(l, at);
  return r === undefined ? null : { kind: 'board', key: r.key, opens: r.opens, lit: r.key === l.key, loud: r.loud, ...(r.repo === undefined ? {} : { repo: r.repo }) };
};
const lineAt = (l: Listed, at: number): Line => {
  const s = sectionAt(l, at);
  if (s === undefined) return blank;
  const w = l.grid.w;
  if (at === s.from) return headLine(s, w, l.grid.fresh);
  const r = rowAt(l, at);
  if (r === undefined) return blank;
  const row = resolved(r, l.grid, { selected: r.key === l.key });
  clockDue(row.wordDue ?? Infinity);
  return keptLine(row, l.grid, { lit: r.key === l.key });
};

type Detail = { readonly lines: readonly Line[]; readonly actionAt?: number; readonly key?: string };
const detailOf = (b: Board, w: number, o: InspectorShape, g: Grid): Detail => {
  if ((b.view?.marked?.length ?? 0) > 0) return { lines: inspectorLines(undefined, w, o, b) };
  const lit = inspectedIn(b);
  const r = lit === undefined ? undefined : resolved(lit, g, { selected: lit.key === litRow(b)?.key });
  // Even a cached head asks for its next reading. Moving cells keep their clock descriptors in these lines.
  clockDue(r?.headDue ?? Infinity);
  const lines = inspectorLines(r, w, o, b);
  return { lines, ...(r === undefined ? {} : { actionAt: inspectorActionAt(r), key: r.key }) };
};

const filterLine = (b: Board, w: number): Line => {
  const count = `${counts.format(b.rows.length)} of ${counts.format((b.all ?? b.rows).length)}`;
  const room = Math.max(0, w - widthOf(count) - MARK_COLS - SIDES);
  const query = b.view?.query ?? '';
  const shown = between([c('t1', query)], Math.max(0, widthOf(query) - room), widthOf(query));
  const used = shown.reduce((n, cell) => n + widthOf(cell.text), 0);
  return [p(' '), c('accent', '/'), p(' '), ...shown, c('accent', '▏'), p(' '.repeat(Math.max(0, w - MARK_COLS - SIDES - used - widthOf(count)))), c('t3', count)];
};

/** Keep lane headings before inspector padding; on tiny panes retain the selected row and compact inspector. */
const SHAPES = [{ air: true, full: true }, { air: false, full: true }, { air: false, full: false }] as const;
const FOOT = 1;
/** The fewest list rows a detail is worth keeping for: a head and the lit row. */
const LIST_FLOOR = 2;
/** The most the details band holds by default: a tall card (a question's options, a plan's steps) fits whole. */
const DETAIL_ROWS = 15;

/** The list cut to the pane: one window over every lane's addresses, never a share per lane (the owner, 2026-10-28:
 *  "let the sections grow vertically with scrolling allowed, since we are already giving accordion"). An open lane
 *  is drawn whole and the list scrolls as one, as Linear's and GitHub Projects' grouped lists do; a fold is how a
 *  lane gives its rows back. `top` is where the wheel left the list (`Board.top`), else `follow`: where it follows
 *  its lit row. */
type Cut = { readonly board: Board; readonly list: Listed; readonly shape: InspectorShape | undefined; readonly shown: number; readonly follow: number; readonly top: number };

/** Rows kept in view under the lit row while the list follows it: the next row down is on screen before you reach it. */
const FOLLOW_MARGIN = 3;
/** A short window keeps the lit row in its upper half: the margin never pushes it off the top. */
const HALF = 2;
const followOf = (list: Listed, shown: number): number => {
  const margin = Math.min(FOLLOW_MARGIN, Math.max(0, Math.floor((shown - 1) / HALF)));
  return list.total <= shown ? 0 : Math.max(0, Math.min(list.total - shown, list.lit - (shown - 1 - margin)));
};
/** A window this short draws no sticky heading and no "more" line: both would cover the rows it is there to show. */
const FURNISHED = 4;

/** The details band's shape and the list rows left above it. The band takes what the selected row's details need,
 *  never a fixed height: blank rows under short details were rows the lanes went without (the owner, 2026-10-28:
 *  "very less column assigned to working, landing, done today"). */
const bandOf = (b: Board, w: number, room: number, list: Listed): { readonly shape: InspectorShape | undefined; readonly shown: number; readonly rows: (s: InspectorShape) => number } => {
  const selected = inspectedIn(b);
  const rows = (s: InspectorShape): number => inspectorRows(selected, w, s, b) + GAP + FOOT;
  const lanes = Math.min(list.total, list.sections.length * (HEAD + GAP) + MARKED_FLOOR);
  const expanded = selected !== undefined && b.view?.details === selected.key;
  const choices = expanded ? [...SHAPES.map((s) => ({ ...s, expanded })), ...SHAPES] : SHAPES;
  const reserved = Math.min(DETAIL_ROWS, Math.max(0, room - lanes), rows(SHAPES[0]));
  const steady = expanded ? undefined : choices.find((s) => rows(s) <= reserved);
  if (steady !== undefined) return { shape: steady, shown: Math.max(0, room - reserved), rows };
  const shape = choices.find((s) => room - rows(s) >= lanes) ?? choices.find((s) => room - rows(s) >= Math.min(list.total, LIST_FLOOR + 1));
  return { shape, shown: Math.max(0, room - (shape === undefined ? 0 : rows(shape))), rows };
};

const cutOf = (b: Board, w: number, room: number): Cut => {
  const list = listOf(b, gridOf(b, w));
  const total = list.total;
  const { shape, shown, rows: bandRows } = bandOf(b, w, room, list);
  const follow = followOf(list, shown);
  const top = b.top === undefined ? follow : clampBack(b.top, { total, shown });
  const cut = { board: b, list, shape, shown, follow, top };
  if (shape === undefined) return cut;
  // A list shorter than its room gives the rest to the details, never to blank lines under it.
  const grown = { ...shape, bodyRows: 1 + Math.max(0, room - Math.min(total, shown) - bandRows(shape)) };
  return { ...cut, shape: grown };
};

const markerLine = (hidden: number, way: '↑' | '↓'): Line => [p('   '), c('t4', `${way} ${counts.format(hidden)} more`)];

/** A line of the window: an address of the list, or the heading of the lane it is scrolled into. */
type Planned = { readonly at: number; readonly sticky?: Section; readonly more?: number };

/** The window's addresses. **The lane you are scrolled into keeps its heading at the top** (a sticky header, as in
 *  Linear and Mail): a row there is covered by it, never a row in the middle. The last line says how much is
 *  below, so the end of the window never reads as the end of the board. Hidden addresses resolve no row. */
const plannedLines = (cut: Cut): readonly Planned[] => {
  const { list, top, shown } = cut;
  const lines: Planned[] = Array.from({ length: Math.max(0, Math.min(shown, list.total - top)) }, (_, i) => ({ at: top + i }));
  const first = sectionAt(list, top);
  if (top > 0 && first !== undefined && lines.length >= FURNISHED && rowAt(list, top) !== undefined) lines[0] = { at: top, sticky: first };
  const last = lines.at(-1);
  if (last !== undefined && lines.length >= FURNISHED && top + lines.length < list.total) lines[lines.length - 1] = { at: last.at, more: rowsFrom(list, last.at) };
  return lines;
};

/** The tasks drawn at or after an address — what "↓ N more" counts: rows, never the headings and blanks between. */
const rowsFrom = (list: Listed, at: number): number => list.sections.reduce((n, s) => {
  const first = s.from + HEAD;
  const end = s.folded ? first : first + s.positions.length;
  return n + Math.max(0, end - Math.max(first, at));
}, 0);

const drawnLine = (cut: Cut, planned: Planned): { readonly line: Line; readonly hit: RowHit | null } => {
  const { list } = cut;
  if (planned.more !== undefined && planned.more > 0) return { line: markerLine(planned.more, '↓'), hit: null };
  const head = planned.sticky ?? list.sections.find((s) => s.from === planned.at);
  if (head !== undefined) return { line: headLine(head, list.grid.w, list.grid.fresh), hit: headHit(head) };
  return { line: lineAt(list, planned.at), hit: hitAt(list, planned.at) };
};

const windowed = (cut: Cut): { readonly lines: readonly Line[]; readonly hits: readonly (RowHit | null)[] } => {
  const drawn = plannedLines(cut).map((planned) => drawnLine(cut, planned));
  return { lines: drawn.map((d) => d.line), hits: drawn.map((d) => d.hit) };
};

/** The board's lines, exactly the pane's room: the list at the top, the detail and the hints at the foot. */
const peeked = (b: Board, w: number, room: number): { readonly lines: readonly Line[]; readonly hits: readonly (RowHit | null)[] } => {
    const rows = b.all ?? b.rows;
    const at = boardIndex(rows).positions.get(b.view?.peek ?? '')?.pos;
    const row = at === undefined ? undefined : rows[at];
    const read = row === undefined ? undefined : resolved(row, gridOf(b, w), { selected: true });
    clockDue(read?.headDue ?? Infinity);
    const lines = [...peekLines(read, b, w, Math.max(0, room - FOOT)), boardFoot(b, w)];
    return { lines, hits: lines.map(() => null) };
};
const laid = (b: Board, w: number, room: number): { readonly lines: readonly Line[]; readonly hits: readonly (RowHit | null)[] } => {
  if (b.view?.peek !== undefined) return peeked(b, w, room);
  const prefix = b.view?.query === undefined ? [] : [blank, filterLine(b, w)];
  const cut = cutOf(b, w, room - prefix.length);
  const inspection: Detail = cut.shape === undefined ? { lines: [] } : detailOf(b, w, cut.shape, cut.list.grid);
  const detail = cut.shape === undefined ? [] : [blank, ...inspection.lines];
  const shown = windowed(cut);
  const foot = cut.shape === undefined ? [] : [boardFoot(b, w)];
  const filler = Math.max(0, room - prefix.length - shown.lines.length - detail.length - foot.length);
  const detailHits = detail.map((_, i) => inspection.key !== undefined && inspection.actionAt !== undefined && inspection.actionAt >= 0 && i === 1 + inspection.actionAt
    ? detailsHit(inspection.key, w, cut.shape ?? {}) : null);
  return { lines: [...prefix, ...shown.lines, ...detail, ...Array.from({ length: filler }, () => blank), ...foot], hits: [...prefix.map(() => null), ...shown.hits, ...detailHits, ...Array.from({ length: filler + foot.length }, () => null)] };
};

/** The pane before its lines: what its room is read off, for the frame and the wheel alike. The board windows its
 *  own list, so the pane around it is always at its top. */
const shellOf = (b: Board, rect: Rect): Pane => ({ id: BOARD_ID, title: boardTabs(b, rect.w, b.tab), focused: b.focused, bleed: true, anchor: 'top', back: 0, lines: [] });

/** The board as a pane in `rect`: laid out to the pane's own field and room, so what is drawn, what the pointer
 *  hits and what the window keeps in view are one layout (R7). */
export const boardPane = (b: Board, rect: Rect): Pane => {
  clockDue(b.until ?? Infinity);
  if (rect.w < 1 || rect.h < 1) return shellOf(b, rect);
  return retainedBoardPane(b, rect, () => {
    const shell = shellOf(b, rect);
    const whole = wholeChangesPane(b, rect);
    if (whole !== null) return { ...whole, id: shell.id };
    if (b.tab !== undefined && b.tab !== 'board') {
      const rows = boardTaskRows(b, windowInto(shell, rect).field);
      return { ...shell, lines: rows.map((row) => row.cells.map((cell) => ({ ...cell, surface: cell.surface ?? row.surface }))), hits: rows.map((row) => row.hit ?? null) };
    }
    const board = laid(b, windowInto(shell, rect).width, paneRoom(shell, rect));
    return { ...shell, lines: board.lines, hits: board.hits };
  });
};

/** What the board's list holds, how many lines of it are in view, and where it is drawn from while it follows its
 *  lit row: what the wheel's place on it is clamped against (`cockpit-live.ts paneRoomsOf`), cut by the one
 *  `cutOf` the frame draws with (R7). */
export const boardRoom = (b: Board, rect: Rect): Room => {
  const whole = wholeChanges(b);
  if (whole !== null) {
    const wide = diffSlideIn(whole, rect).wide;
    return { total: diffDocIn(whole, rect).lines.length, shown: paneRoom(diffPane(whole, rect), rect), ...(wide > 0 ? { wide } : {}) };
  }
  const shell = shellOf(b, rect);
  if (b.tab !== undefined && b.tab !== 'board') return boardTaskRoom(b, windowInto(shell, rect).field);
  if (b.view?.peek !== undefined) return { total: 0, shown: 0 };
  const cut = cutOf(b, windowInto(shell, rect).width, paneRoom(shell, rect) - (b.view?.query === undefined ? 0 : SIDES));
  return { total: cut.list.total, shown: cut.shown, from: cut.follow };
};

/** The preview's thumb uses its own field and gutter, just as its code and wheel do. */
export const boardPreviewSlide = (b: Board, rect: Rect): ReturnType<typeof diffSlideIn> & { readonly focused: boolean } => {
  const field = windowInto(shellOf(b, rect), rect).field;
  const wide = boardTaskRoom(b, field).wide ?? 0;
  return { wide, left: Math.min(b.left ?? 0, wide), code: codeCols(field.w), focused: b.focused };
};
