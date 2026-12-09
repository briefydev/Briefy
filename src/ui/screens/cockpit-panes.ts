// The cockpit's panes (the herdr brief, step "panes"): every pane is a bordered rectangle with a column of air
// inside it, and the border is the only thing that says which one has the keys.
//
// herdr spends no border on a lone pane (`ui/panes.rs:126-129`) and ours did the same until 17.9. It is the one
// place the reference is not followed: a pane that only draws its edges once there are two of them is a surface
// that changes shape as you split it, and the work pane is where a worker's own screen lives — a screen inside
// a rectangle reads as a screen, and the same screen bleeding into the sidebar's rule reads as a mistake.
//
// The split tree is herdr's (`src/layout.rs`): a node is either a pane or a division of its rectangle, and the
// same walk answers both "where does each pane go" and "which pane is left of this one". Directional focus falls
// out of the rectangles rather than out of a list order, which is the whole reason herdr keeps a tree.
//
// The scroll mark is on the pane's own right border (`scroll.ts marksOf`; the owner, 2026-11-11): a heavy
// stretch of the line, lit while the pane is scrolled and gone at its live end.
import { between, cellsWide, clipWords, shortPaths } from '../paint/lay.js';
import { wrapRuns } from './wrap.js';
import { inkOf } from '../theme.js';
import { awayOf, litOf, MARK, marksOf, thumbsOf, topOf, windowOf, type Anchor, type Lit, type View, type Windowed } from './scroll.js';
import { c, widthOf, type Caret, type Cell, type Ink, type Placement, type RowHit } from '../paint/model.js';
import { box, type Canvas } from './canvas.js';
import { hoverKey } from './keys.js';
import { drawNew } from './pane-new.js';
import { closeCols, drawClose } from './pane-close.js';
import type { Rect } from './layout.js';

/** The border costs a column each side and a row top and bottom. */
const BORDER = 1;
const BORDERS = BORDER + BORDER;
/** The title starts at the column after the corner, which is where herdr cuts it in (`ui/panes.rs:646`), and is
 *  cut to the pane less its two corners and the space each side of it. */
const TITLE_FROM = 1;
const TITLE_CHROME = 4;
/** A column of air inside the border, both sides: text Briefy draws never touches the rule it sits in. A
 *  **vendor** pane has none — herdr puts the worker's terminal directly inside the border, and the breathing you
 *  see in herdr's own screenshots is the coding CLI's own margin, not herdr's (§0). */
const INSET = 1;
/** A blank row under the top border, and one over the composer's rule (§1). Briefy's own content only. */
const AIR = 1;
/** Two of a thing: the two sides a pane spends its border and its inset on. */
const SIDES = 2;
/** What a pane spends on chrome across its width: two borders and two insets. */
const PANE_CHROME = (BORDER + INSET) * SIDES;
/** What a **vendor** pane spends across its width: its two borders, and nothing else. */
export const VENDOR_CHROME = BORDER * SIDES;

/** A pane's rows: an array, or a document that lays a row out only when the window asks for it (`scroll.ts`). */
type Lines = Windowed<readonly Cell[]>;
const isRows = (lines: Lines): lines is readonly (readonly Cell[])[] => Array.isArray(lines);

export type Pane = {
  readonly id: string;
  readonly title?: string | {
    readonly cells: readonly Cell[];
    /** Drawn in the air under the title; the pane's field and border keep their geometry. */
    readonly under?: readonly Cell[];
    readonly tabs?: readonly { readonly id: string; readonly from: number; readonly to: number }[];
  };
  readonly focused?: boolean;
  readonly lines: Lines;
  /** How far back from the live end the pane is scrolled; a bar appears only when that means something. */
  readonly back?: number;
  /** A worker pane you can close: `✕` at the right end of its top border (`pane-close.ts`). */
  readonly closable?: boolean;
  /** The rows that arrived under the pane while it is read back through (`cockpit-tree.ts anchored`): its
   *  `▼ n new` mark counts them. Absent at the live end, where nothing can be unseen. */
  readonly unseen?: number;
  /** Frames left of the scroll mark's light (`scroll.ts GLOW`): the pane was just scrolled. Absent, the mark is
   *  quiet where the pane is left scrolled away and not drawn at all where it opened. */
  readonly glow?: number;
  /** Right-aligned in the top border: the diff pane's `n/m`, and nothing anywhere else. */
  readonly counter?: string;
  /** A quiet word after the title, in the top border: the diff pane's `pinned` (§B8), and nothing else. It is in
   *  `overlay0` whether or not the pane has the keys — it says something about the pane, not about the focus. */
  readonly note?: string;
  /** Quiet words after the title and its note that give way before either does: a task's branch and where it lands
   *  (task row 123), longest first — the first that fits is drawn, none where none does. Never cut mid-word. */
  readonly aside?: readonly string[];
  /** **Where you are**, while the pane is read back through (the owner, 2026-11-11): the turn the top row
   *  belongs to, said quietly in the row of air under the title — which is otherwise blank, so the rows keep
   *  theirs — and a press on it puts that turn's first row at the top. Never on a worker's own terminal, which
   *  has no air and no turns of ours. */
  readonly here?: { readonly cells: readonly Cell[]; readonly turn: number };
  /** Where the program inside has left its cursor, in this pane's own content rows and columns. Drawn as the
   *  terminal's real cursor, because a worker's screen with our caret drawn on it is not the worker's screen. */
  readonly caret?: Caret;
  /** The lines are a worker's own terminal, not Briefy's prose: they go **directly** inside the border, with no
   *  column of air and no blank row under it (§0). Anything Briefy draws itself keeps both. */
  readonly vendor?: boolean;
  /** Board bands span the inside width while retaining the title's air row. */
  readonly bleed?: boolean;
  /** Which end the pane opens at (`scroll.ts`). A terminal opens at its live end; the diff is a **document** and
   *  opens at its top, because a change you meet in the middle of its last hunk is a change nobody can read. */
  readonly anchor?: Anchor;
  /** Rows at the foot of the pane that the pane itself does not draw, because something else does: the dock's
   *  composer and its status line (P6). They are inside the box, so the box, the title and the scrollbar stay
   *  this file's, and how much of the content is on screen — the number every write to `back` is clamped
   *  against — stays one answer (R7). */
  readonly foot?: number;
  /** The row that stays at the foot of the pane whatever it is scrolled to: a headless worker's living row —
   *  what it is doing now, how long, what that has cost — which is the heartbeat of the pane and must never
   *  scroll away with the rows above it (the owner, 2026-09-14). Drawn on the last inner row; the content's field
   *  loses that row, through the same arithmetic the scrollbar and every write to `back` read (R7). */
  readonly living?: readonly Cell[];
  /** The line under the living row — `⎿  Next: …`, the plan's next step (the design, 2026-10-22) — kept with it. */
  readonly next?: readonly Cell[];
  /** What each line stands for to the pointer, in step with `lines` (slice #2): paint-inert, read by the hit
   *  test through the same window the lines were drawn through. Absent on a picture that is not Briefy's own. */
  readonly hits?: readonly (RowHit | null)[];
  /** The line the pointer rests on (T18 row 4), as an index into `lines`: drawn on the raised ground, the row
   *  and nothing else. Absent on a recorded state and wherever the pointer is not. */
  readonly lift?: number;
  /** The border's pulse (T18 row 5): a card landed on this worker or it failed, and for three frames the box
   *  wears the flash's ink — the accent or the red — stepping down to the hairline on the last. */
  readonly pulse?: { readonly ink: Ink; readonly left: number };
  /** The worker's own hue (T18 row 8, `ui/hue.ts`): the title wears it, so the same worker is the same colour
   *  on every surface. Focus stays the border's to say. Absent on a recorded state and on a pane with no worker. */
  readonly hue?: Ink;
  /** The pictures placed on the lines (T18 row 9), in step with `lines`: the painter draws each over the box
   *  of blank rows under its line, at the screen cell the line was drawn at. */
  readonly pictures?: readonly (Placement | null)[];
  /** The text selected in this pane (T18 row 7), in its own lines and columns, first end first: drawn on the
   *  focus ground — whole lines between the ends, the ends from and to their columns. */
  readonly selection?: { readonly from: { readonly index: number; readonly column: number }; readonly to: { readonly index: number; readonly column: number } };
};

/** A pane, or a rectangle divided between two children. `at` is the first child's share, 0..1. */
export type Node = { readonly pane: string } | { readonly dir: 'beside' | 'under'; readonly at: number; readonly a: Node; readonly b: Node };
type Split = Exclude<Node, { readonly pane: string }>;

const isPane = (n: Node): n is { readonly pane: string } => 'pane' in n;

/** The two rectangles a split divides its own into. The halves are **adjacent**: each draws its own box, so two
 *  panes side by side read as `┐┌` with no column between them, which is what every capture shows. A gap column
 *  there put our second pane one column right of herdr's in every split state (found by the capture diff). */
const halvesOf = (n: Split, rect: Rect): readonly [Rect, Rect] => {
  if (n.dir === 'beside') {
    const w = Math.max(0, Math.round(rect.w * n.at));
    return [{ ...rect, w }, { ...rect, x: rect.x + w, w: Math.max(0, rect.w - w) }];
  }
  const h = Math.max(0, Math.round(rect.h * n.at));
  return [{ ...rect, h }, { ...rect, y: rect.y + h, h: Math.max(0, rect.h - h) }];
};

/** Where every pane in a tree lands. */
export const paneRects = (n: Node, rect: Rect): readonly { readonly id: string; readonly rect: Rect }[] => {
  if (isPane(n)) return [{ id: n.pane, rect }];
  const [a, b] = halvesOf(n, rect);
  return [...paneRects(n.a, a), ...paneRects(n.b, b)];
};

/** A border between two siblings (slice #2): which way the split runs, the path to it from the root, the
 *  rectangle it divides, and the column or row the second child begins on — the first child's border is the
 *  cell before it. The same walk that placed the panes (R7), so a drag picks up exactly the line that was drawn. */
export type SplitEdge = { readonly dir: Split['dir']; readonly path: readonly ('a' | 'b')[]; readonly rect: Rect; readonly at: number };

export const splitEdges = (n: Node, rect: Rect, path: readonly ('a' | 'b')[] = []): readonly SplitEdge[] => {
  if (isPane(n)) return [];
  const [a, b] = halvesOf(n, rect);
  return [{ dir: n.dir, path, rect, at: n.dir === 'beside' ? b.x : b.y }, ...splitEdges(n.a, a, [...path, 'a']), ...splitEdges(n.b, b, [...path, 'b'])];
};

/** The pane in a direction from another, by rectangle: the nearest whose centre lies that way and whose span
 *  overlaps. herdr's `find_in_direction`, which is why the tree exists rather than an array. */
export const inDirection = (rects: readonly { readonly id: string; readonly rect: Rect }[], from: string, dir: 'h' | 'j' | 'k' | 'l'): string | null => {
  const here = rects.find((r) => r.id === from)?.rect;
  if (here === undefined) return null;
  const wants = (r: Rect): boolean =>
    dir === 'h' ? r.x + r.w <= here.x : dir === 'l' ? r.x >= here.x + here.w : dir === 'k' ? r.y + r.h <= here.y : r.y >= here.y + here.h;
  const overlaps = (r: Rect): boolean => (dir === 'h' || dir === 'l' ? r.y < here.y + here.h && here.y < r.y + r.h : r.x < here.x + here.w && here.x < r.x + r.w);
  const near = rects.filter((r) => r.id !== from && wants(r.rect) && overlaps(r.rect));
  const cost = (r: Rect): number => (dir === 'h' ? here.x - r.x - r.w : dir === 'l' ? r.x - here.x - here.w : dir === 'k' ? here.y - r.y - r.h : r.y - here.y - here.h);
  return near.sort((a, b) => cost(a.rect) - cost(b.rect))[0]?.id ?? null;
};

/** A pane's border says which one has the keys and nothing else: the accent where they are, the quiet step
 *  everywhere else (`ui/panes.rs:485-494`). It was the hairline ink until the colour gate ran — a border a shade
 *  off the ground is not a border, and herdr's is two steps brighter than that. */
/** …and, for the three frames of a pulse (T18 row 5), the flash's ink, then the hairline, then its own. */
const edgeOf = (p: Pane): Ink => {
  if (p.pulse !== undefined && p.pulse.left > 0) return p.pulse.left === 1 ? 'edge' : p.pulse.ink;
  return p.focused === true ? inkOf('accent') : inkOf('overlay0');
};

/** What the top edge spends on the right of the title: the counter and the note. */
type Room = { readonly counter: string; readonly note: string };

const titleText = (p: Pane): string => typeof p.title === 'string' ? p.title : p.title?.cells.map((cell) => cell.text).join('') ?? '';

/** The title as it is actually cut into the top edge: what is left of it once the corners, its own two spaces,
 *  the counter and the note have had their columns. */
const titleOf = (p: Pane, rect: Rect, room: Room): string => {
  const cols = Math.max(0, rect.w - TITLE_CHROME + Number(p.bleed === true) - widthOf(room.counter) - widthOf(room.note));
  return (typeof p.title === 'object' ? clipWords : shedTitle)(titleText(p), cols);
};

/** A title gives way whole parts at a time, never a word cut (design 286, slice 5): its ` · rest` tail first —
 *  `shell · alpha` is `shell`, never `shell · a` — then a path's folders, so its file is still named, then words. */
const shedTitle = (title: string, cols: number): string => {
  if (widthOf(title) <= cols) return title;
  const head = title.split(' · ')[0] ?? title;
  return widthOf(head) <= cols ? head : clipWords(shortPaths(head, cols), cols);
};

/** The counter, and after it the room the close mark is drawn in: the title is cut short of both. */
const counterOf = (p: Pane): string => `${p.counter === undefined ? '' : ` ${p.counter} `}${' '.repeat(closeCols(p))}`;
const noteOf = (p: Pane): string => (p.note === undefined ? '' : `${p.note} `);
const roomOf = (p: Pane): Room => ({ counter: counterOf(p), note: noteOf(p) });

/** A space each side of the word, inside the rule. */
const TITLE_PADS = 2;

/** Where the title lands in the top border, in the pane's own columns, and how many cells it covers — the
 *  **drawn** word, from the same cut `border` makes of it (R7). A caller that hit-tests the title measured the
 *  string instead: `.length` where this cuts in cells, and the whole of `p.title` where this may have kept
 *  half of it. A repo name longer than the dock is wide therefore claimed the entire top rule as its title, so
 *  the dock's own edge could not be dragged at all, and a name in a script that draws wide put the fold a
 *  column or more off the word (the R20 review of pass 3). */
export const titleSpan = (p: Pane, rect: Rect): { readonly from: number; readonly w: number } => {
  const title = titleOf(p, rect, roomOf(p));
  return { from: TITLE_FROM, w: title === '' ? 0 : Math.min(rect.w - BORDERS, widthOf(title) + TITLE_PADS) };
};

/** Rich title tabs answer only for labels that survived the border's own cut, inside its padding. */
export const titleTabAt = (p: Pane, rect: Rect, x: number): string | null => {
  if (typeof p.title !== 'object') return null;
  const span = titleSpan(p, rect);
  const column = x - rect.x - span.from - 1;
  return p.title.tabs?.find((tab) => tab.to <= span.w - TITLE_PADS && column >= tab.from && column < tab.to)?.id ?? null;
};

/** The column a pane's aside words start at, from its left edge: after the title as it is cut and the note. */
export const asideAt = (p: Pane, rect: Rect): number => {
  const room = roomOf(p);
  const title = titleOf(p, rect, room);
  return TITLE_FROM + (title === '' ? 0 : widthOf(title) + TITLE_PADS) + widthOf(room.note);
};

/** The first of a pane's aside words that fits `room` with a space after it, or '' — never one cut mid-word. */
const asideOf = (p: Pane, room: number): string => {
  const fit = p.aside?.find((words) => widthOf(words) + 1 <= room);
  return fit === undefined ? '' : `${fit} `;
};

/** Rich titles use the same cut and hit span as plain titles, retaining each label's ink and weight. */
const titleCells = (p: Pane, title: string): readonly Cell[] => {
  const ink = p.hue ?? (p.focused === true ? inkOf('accent') : inkOf('subtext0'));
  if (typeof p.title !== 'object') return [c(ink, ` ${title} `)];
  const cut = title !== titleText(p);
  const prefix = cut ? title.replace(/…$/u, '') : title;
  return [c(ink, ' '), ...between(p.title.cells, 0, widthOf(prefix)), ...(cut ? [c('t3', '…')] : []), c(ink, ' ')];
};

/** The box, and the title cut into its top edge from the second column; the counter at its right end. */
const border = (canvas: Canvas, p: Pane, rect: Rect): void => {
  const right = rect.x + rect.w - 1;
  box(canvas, rect, edgeOf(p));
  const room = roomOf(p);
  const { counter, note } = room;
  const title = titleOf(p, rect, room);
  if (title !== '') canvas.put(rect.x + TITLE_FROM, rect.y, [...titleCells(p, title), c(inkOf('overlay0'), note)], rect.w - TITLE_FROM - BORDER);
  const from = asideAt(p, rect);
  const aside = asideOf(p, rect.w - from - widthOf(counter) - TITLE_FROM - BORDER);
  if (aside !== '') canvas.put(rect.x + from, rect.y, [c(inkOf('overlay0'), aside)], widthOf(aside));
  if (counter !== '') canvas.put(right - TITLE_FROM - widthOf(counter) + 1, rect.y, [c(inkOf('overlay0'), counter)], widthOf(counter));
};

/** The rows a pane shows. Briefy's own rows keep a column of margin at their right once they outgrow the pane,
 *  as they always were laid out to; a worker's terminal keeps every column, because the scroll mark is on the
 *  border and takes none (`mark`).
 *
 *  **Nothing of Briefy's is drawn inside a pane any more** (§2): the composer and the action bar are one strip
 *  under the whole pane tree (`cockpit-strip.ts`), so a worker pane is the worker's terminal edge to edge.
 *
 *  Where a pane's rectangles are: Briefy's own inner rectangle, and the field its lines are drawn in — the
 *  whole thing inside the border for a worker's screen, one column and one row further in for our own prose. */
export const paneInner = (rect: Rect, o: { readonly bleed?: true } = {}): Rect => {
  const inset = o.bleed === true ? 0 : INSET;
  return { x: rect.x + BORDER + inset, y: rect.y + BORDER, w: Math.max(0, rect.w - (BORDER + inset) * SIDES), h: Math.max(0, rect.h - BORDERS) };
};
const fieldOf = (p: Pane, rect: Rect, inner: Rect): Rect => {
  const foot = Math.max(0, p.foot ?? 0) + (p.living === undefined ? 0 : 1) + (p.next === undefined ? 0 : 1);
  if (p.bleed === true) return { x: rect.x + BORDER, y: inner.y + AIR, w: Math.max(0, rect.w - VENDOR_CHROME), h: Math.max(0, inner.h - AIR - foot) };
  return p.vendor === true
    ? { x: rect.x + BORDER, y: rect.y + BORDER, w: Math.max(0, rect.w - VENDOR_CHROME), h: Math.max(0, rect.h - BORDERS - foot) }
    : { ...inner, y: inner.y + AIR, h: Math.max(0, inner.h - AIR - foot) };
};

/** How many rows of content a pane actually shows. **Exported because the diff pane's `n/m` counts the hunks in
 *  the window that was drawn** (§3): computing that from the rectangle a second way is how a counter comes to
 *  disagree with the rows under it (R7). */
export const paneRoom = (p: Pane, rect: Rect): number => fieldOf(p, rect, paneInner(rect)).h;

/** Where a pane's lines are, as the window that shows them. */
const viewOf = (p: Pane, shown: number): View => ({ total: p.lines.length, shown, back: p.back ?? 0, ...(p.anchor === undefined ? {} : { anchor: p.anchor }) });

/** The column Briefy's own rows leave free once they overflow; a worker's terminal leaves none. */
const marginOf = (p: Pane, at: View): number => (p.vendor !== true && thumbsOf(at).length > 0 ? 1 : 0);

/** The window a pane's lines are drawn through: the field, the index of the first line shown, and the columns
 *  a row has once its margin is taken (`marginOf`). **One arithmetic**, read by the drawing below and by the hit test
 *  (E35's rule: the click resolves against what drew the frame, never a copy of it). */
export const windowInto = (p: Pane, rect: Rect): { readonly field: Rect; readonly top: number; readonly width: number } => {
  const field = fieldOf(p, rect, paneInner(rect));
  const at = viewOf(p, field.h);
  return { field, top: topOf(at), width: field.w - marginOf(p, at) };
};

/** The line drawn at a screen cell, and the column within it — or nothing: the border, the air, the living row,
 *  the margin's column and a row past the last line. Vendor text uses its own field geometry too. */
export const contentIndexAt = (p: Pane, rect: Rect, x: number, y: number): { readonly index: number; readonly column: number } | null => {
  if (p.lines.length === 0) return null;
  const { field, top, width } = windowInto(p, rect);
  const row = y - field.y;
  const column = x - field.x;
  if (row < 0 || row >= field.h || column < 0 || column >= width) return null;
  const index = top + row;
  return index < p.lines.length ? { index, column } : null;
};

/** The cell of a worker's own terminal under a screen cell — its row counted in the program's screen, which is the
 *  last `rows` of the pane's lines — or nothing: the border, a scrollback row, past the edge (task row 7: the mouse a
 *  program asked for goes to the cell it was pressed on). The window is the one the drawing reads (R7). */
export const terminalCellAt = (p: Pane, rect: Rect, at: { readonly x: number; readonly y: number; readonly rows: number }): { readonly row: number; readonly col: number } | null => {
  if (p.vendor !== true) return null;
  const { field, top, width } = windowInto(p, rect);
  const row = at.y - field.y;
  const col = at.x - field.x;
  if (row < 0 || row >= field.h || col < 0 || col >= width) return null;
  const onScreen = top + row - (p.lines.length - at.rows);
  return onScreen >= 0 && onScreen < at.rows ? { row: onScreen, col } : null;
};

const content = (canvas: Canvas, p: Pane, inner: Rect, field: Rect): Drawn => {
  if (inner.w <= 0 || inner.h <= 0) return { caret: null };
  return { caret: lines(canvas, p, field, field.h) };
};

/** The lifted row's key, one glyph in its right margin (slice 6a): nothing where the row has none, nor on any other row. */
const liftedKey = (canvas: Canvas, p: Pane, index: number, margin: { readonly x: number; readonly y: number }): void => {
  const key = p.lift === index ? hoverKey(p.hits?.[index]) : null;
  if (key !== null) canvas.glyph(margin.x, margin.y, { ink: inkOf('accent'), text: key });
};

/** A picture belongs to the visible part of its pane. A column outside the field has no box. */
const panePicture = (canvas: Canvas, picture: Placement, field: Rect): void => {
  if (picture.column < 0 || picture.column >= field.w) return;
  const cols = Math.min(picture.cols, field.w - picture.column, canvas.cols - field.x - picture.column);
  const rows = Math.min(picture.rows, field.h, canvas.rows - field.y);
  if (cols > 0 && rows > 0) canvas.place(field.y, { ...picture, column: field.x + picture.column, cols, rows });
};

/** The rows themselves. Returns where the pane's own caret landed on screen, if it is in view at all. */
const lines = (canvas: Canvas, p: Pane, inner: Rect, room: number): Caret | null => {
  const at = viewOf(p, room);
  const width = inner.w - marginOf(p, at);
  const shown = windowOf(p.lines, at);
  const top = topOf(at);
  for (const [i, line] of shown.entries()) {
    // The row under the pointer lifts (T18 row 4): its ground steps up across the field, the cells stay theirs.
    if (p.lift !== undefined && top + i === p.lift) canvas.ground({ x: inner.x, y: inner.y + i, w: width, h: 1 }, 'raise');
    const picked = selectedSpan(p, top + i, width);
    canvas.put(inner.x, inner.y + i, line, width);
    // Selection also covers cells with their own background, including vendor output.
    if (picked !== null) canvas.ground({ x: inner.x + picked.from, y: inner.y + i, w: picked.to - picked.from, h: 1 }, 'focus');
    const picture = p.pictures?.[top + i];
    if (picture !== undefined && picture !== null) panePicture(canvas, picture, { x: inner.x, y: inner.y + i, w: width, h: room - i });
    liftedKey(canvas, p, top + i, { x: inner.x + width - 1, y: inner.y + i });
  }
  return caretIn(p, inner, { top, shown: shown.length, width });
};

/** The columns of a line the selection covers (T18 row 7): from its start on the first line and to its end on
 *  the last, the whole width between; null on a line outside it. */
const selectedSpan = (p: Pane, index: number, width: number): { readonly from: number; readonly to: number } | null => {
  const sel = p.selection;
  if (sel === undefined || index < sel.from.index || index > sel.to.index) return null;
  const from = index === sel.from.index ? Math.min(sel.from.column, width) : 0;
  const to = index === sel.to.index ? Math.min(sel.to.column + 1, width) : width;
  return to > from ? { from, to } : null;
};

/** Where the pane's own caret landed on screen, or null when it is scrolled out of view or past the field. */
const caretIn = (p: Pane, inner: Rect, o: { readonly top: number; readonly shown: number; readonly width: number }): Caret | null => {
  const caret = p.caret;
  if (caret === undefined) return null;
  const row = caret.row - o.top;
  return row < 0 || row >= o.shown || caret.col >= o.width ? null : { row: inner.y + row, col: inner.x + caret.col };
};

/** Whether a pane draws its `here` row: Briefy's own rows, under a plain title, with the row of air to put it in. */
const hereShown = (p: Pane, inner: Rect): boolean => p.here !== undefined && p.vendor !== true && p.bleed !== true && typeof p.title !== 'object' && inner.w > 0 && inner.h > AIR;

const drawHere = (canvas: Canvas, p: Pane, inner: Rect): void => {
  if (p.here !== undefined && hereShown(p, inner)) canvas.put(inner.x, inner.y, p.here.cells, inner.w);
};

/** The turn the `here` row under a screen cell stands for, or null: only its own words answer, not the air after. */
export const hereAt = (p: Pane, rect: Rect, x: number, y: number): number | null => {
  const inner = paneInner(rect);
  if (p.here === undefined || !hereShown(p, inner) || y !== inner.y) return null;
  return x >= inner.x && x < inner.x + Math.min(inner.w, cellsWide(p.here.cells)) ? p.here.turn : null;
};

/** The mark's ink for how lit it is: bright the moment the pane is scrolled, a step down as it fades, then the
 *  border's own — a heavy stretch of the line the pane already draws, which is as quiet as a mark can be. */
const markInk = (p: Pane, lit: Lit): Ink => {
  if (lit === 'rest') return edgeOf(p);
  if (p.focused === true) return lit === 'lit' ? inkOf('text') : inkOf('subtext0');
  return lit === 'lit' ? inkOf('subtext0') : inkOf('overlay1');
};

/** The scroll mark, on the right border beside the rows it measures: nothing where the pane fits, nothing at the
 *  place it opened at unless it was just scrolled, and never a column of the content (the owner, 2026-11-11). */
const mark = (canvas: Canvas, p: Pane, rect: Rect, field: Rect): void => {
  const at = viewOf(p, field.h);
  const lit = litOf({ glow: p.glow, away: awayOf(at) });
  if (lit === null || rect.w < BORDERS) return;
  const ink = markInk(p, lit);
  for (const [i, half] of marksOf(at).entries()) {
    if (half !== null) canvas.glyph(rect.x + rect.w - 1, field.y + i, { ink, text: MARK[half] });
  }
};

/** One pane onto the canvas: the box, its column of air, and the content inside that.
 *
 *  **Every pane draws its border, alone or not** (the design system P1, and the owner's ask of 2026-09-07).
 *  herdr spends no border on a lone pane; here the composer and the diff pane make every pane one of several in
 *  spirit, so the box is always drawn. This is the one place the cockpit deliberately differs from the capture,
 *  and E44's mask names it rather than hiding it. */
export const drawPane = (canvas: Canvas, p: Pane, rect: Rect): Drawn => {
  if (rect.w <= 0 || rect.h <= 0) return { caret: null };
  border(canvas, p, rect);
  if (typeof p.title === 'object' && p.title.under !== undefined && rect.h > BORDERS) {
    canvas.put(rect.x + TITLE_FROM + BORDER, rect.y + BORDER, p.title.under, Math.max(0, rect.w - TITLE_CHROME));
  }
  // The composer's rectangle: inside the border with a column of air, because Briefy draws it. The lines'
  // rectangle is the same, unless the lines are the worker's own terminal — then the whole field inside the
  // border, from its first row, so what is drawn is the program's picture and not a framed copy of it (§0).
  const inner = paneInner(rect);
  const field = fieldOf(p, rect, inner);
  const drawn = content(canvas, p, inner, field);
  mark(canvas, p, rect, field);
  drawHere(canvas, p, inner);
  drawNew(canvas, p, rect);
  drawClose(canvas, p, rect);
  if (p.living !== undefined && inner.w > 0 && inner.h > 0) {
    const at = livingAt(p, rect, inner);
    canvas.put(inner.x, at, p.living, inner.w);
    if (p.next !== undefined) canvas.put(inner.x, at + 1, p.next, inner.w);
  }
  return drawn;
};

/** **Where the living row is drawn** (the owner, 2026-10-22, after the reference CLIs' own): under the last row,
 *  one blank between, while the rows leave room under them and the pane is at its live end — the work and what it is
 *  doing now read as one thing, with no field of nothing between them. Once the rows fill the pane, or it is scrolled
 *  back, the row is at the foot, where it stays whatever the rows do. Its room at the foot is kept either way
 *  (`fieldOf`), so the rows never move when it comes or goes. */
const livingAt = (p: Pane, rect: Rect, inner: Rect): number => {
  const foot = inner.y + inner.h - 1 - (p.next === undefined ? 0 : 1);
  if ((p.back ?? 0) !== 0) return foot;
  const { field, top } = windowInto(p, rect);
  const shown = Math.min(Math.max(0, p.lines.length - top), field.h);
  return Math.min(foot, field.y + shown + (shown > 0 ? 1 : 0));
};

/** The columns Briefy's own rows are laid out to inside a pane: the inner width less the column of margin they
 *  keep once they overflow — so a row's fact column never sits in it (R7: the number the rows are
 *  built to is the number they are drawn in). */
export const paneField = (rect: Rect): number => Math.max(0, rect.w - PANE_CHROME - 1);

/** A row too wide for `cols`, wrapped under its own indent: `  + src/index.ts` stays a row of the list it is in. */
const hung = (cells: readonly Cell[], cols: number): readonly (readonly Cell[])[] => {
  const text = cells.map((cell) => cell.text).join('');
  const indent = text.length - text.trimStart().length;
  if (cellsWide(cells) <= cols || indent >= cols) return [cells];
  return wrapRuns(cells, cols - indent).map((line) => [c('plain', ' '.repeat(indent)), ...line]);
};

/** A picture of Briefy's own with nothing on it to press — a demo's worker screen, `no worker on this pane` — wrapped
 *  to the columns it is drawn in (design 286, slice 5): `> building the index`, never `> building the i`. A
 *  worker's own terminal wraps itself, and rows that carry hits were laid out to `paneField` already, so neither is
 *  touched. Wrapping can bring the margin, which takes a column, so the width is read again after (R7: the drawing's
 *  own window, and the pane the hit test reads is this one). */
export const pictureFit = (p: Pane, rect: Rect): Pane => {
  // A document lays its rows out only when the window asks for them, and is never a picture.
  if (p.vendor === true || p.hits !== undefined || !isRows(p.lines)) return p;
  const rows = p.lines;
  const fit = (cols: number): Pane => (cols <= 0 || rows.every((cells) => cellsWide(cells) <= cols) ? p : { ...p, lines: rows.flatMap((cells) => hung(cells, cols)) });
  const once = fit(windowInto(p, rect).width);
  const width = windowInto(once, rect).width;
  return width < windowInto(p, rect).width ? fit(width) : once;
};

/** What a pane leaves behind: where the program's cursor landed, if it is in view at all. */
export type Drawn = { readonly caret: Caret | null };

/** Every pane of a tree, drawn into one rectangle. */
export const drawPanes = (canvas: Canvas, tree: Node, rect: Rect, o: { readonly panes: readonly Pane[] }): Drawn & { readonly rects: readonly { readonly id: string; readonly rect: Rect }[] } => {
  const rects = paneRects(tree, rect);
  let caret: Caret | null = null;
  for (const at of rects) {
    const pane = o.panes.find((p) => p.id === at.id);
    if (pane === undefined) continue;
    caret = drawPane(canvas, pictureFit(pane, at.rect), at.rect).caret ?? caret;
  }
  return { rects, caret };
};
