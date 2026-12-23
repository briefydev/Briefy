// The cockpit, composed (the herdr brief, steps "diff pane" and "status, toasts, modals"). Everything above this
// file draws a region; this one decides where the regions are and writes them onto one canvas.
//
// The diff pane is the one region herdr does not have, and it is the reason the surface splits at all: its body
// is `diff.ts`'s, unchanged, because a second diff renderer is the duplication R7 forbids and because that one
// already obeys the rule the pane exists for — nothing in it comes from the worker's mouth.
//
// **Every dialog is one component** (row 10, the owner, 2026-09-16): the reference CLI's grammar (`dialog.ts`),
// placed over the surface by `cockpit-dialog.ts`, and only the top of the stack is drawn, so two open dialogs
// never bleed through. Notices overlay their content corner, held clear of pane borders and the composer.
import { workLabel } from '../../core/goal.js';
import { takeCells } from '../paint/lay.js';
import { GLYPH } from '../../core/glyphs.js';
import { groundOf, inkOf } from '../theme.js';
import { canvasOf, type Canvas } from './canvas.js';
import { diffDoc, emptyChange, type DiffDoc, type DiffFolds } from './diff.js';
import { drawSlide, slideIn, type Slide } from './diff-slide.js';
import { drawPanes, paneField, paneInner, paneRects, paneRoom, VENDOR_CHROME, type Node, type Pane } from './cockpit-panes.js';
import { aboveRect, choiceRect, composerFit, composerRect, DOCK_ID, dockPane, drawDock, type Dock } from './cockpit-dock.js';
import { composerShape } from './cockpit-strip.js';
import { trayCaretIn, drawMenu, drawModal, menuRect, whereOf, within, type Where } from './cockpit-dialog.js';
import { drawTray } from './glass-box.js';
import { aboveOf, drawToasts, unsaid } from './dock-above.js';
import { topOf } from './scroll.js';
import { besideOpen, layout, type Cockpit as Geometry, type Rect, type Rects } from './layout.js';
import { RIGHT_FOLD_GLYPHS, markOf, sidebarRows, type Sidebar, type State } from './cockpit-sidebar.js';
import { tabRows, type TabBar } from './cockpit-tabs.js';
import { boardPane, boardPreviewSlide } from './cockpit-board.js';
import { wholeChanges } from './board-task-pane.js';
import type { Board } from './board-model.js';
import { drawGrips, gripsOf, type Handling } from './grips.js';
import { bold, c, type Caret, type Cell, type Ink, type Screen } from '../paint/model.js';
import type { Key, Kind, Toast } from './dialog.js';
import type { Capsule } from './capsule-box.js';
import type { ReviewHunk } from '../review.js';
import type { DiffFile } from '../live.js';
import { plannedRows } from './diff-held.js';
import { drawRowMenu, type RowMenuSheet } from './row-menu.js';
import type { Look } from '../caps.js';

/** Every dialog the cockpit opens, by name. */
export type ModalId = 'command' | 'settings' | 'dial' | 'usage' | 'picker' | 'menu' | 'newTask' | 'browse' | 'view' | 'card' | 'timeline' | 'osPicker' | 'confirm';

/** One dialog, in the reference CLI's grammar (`dialog.ts`): what kind it is, what it says about itself, its
 *  rows, and the keys it answers. The drawing is `cockpit-dialog.ts`'s; a builder only fills these in. */
export type Modal = {
  /** Which dialog this is. Set by the builder that made it, because that is the one place that knows (R7) —
   *  the pointer needs it to turn a press on a row into the key that row answers to (M1). */
  readonly id?: ModalId;
  /** Which of the reference CLI's dialogs it is: a **card** that arrived unasked (a permission), a **question**
   *  a worker asks, a dialog you **opened** (the picker, the plan, the settings, the browser), or the `/`
   *  **menu**, which the dock draws above the composer rather than the surface (`dock-above.ts`). The kind
   *  decides the rule across the top and the indent of every row. */
  readonly kind: Kind;
  /** Bold in the accent — or, on a question, the words of its chip: `#12 asks`. */
  readonly title: string;
  /** A quiet word at the right of the title row: the file a plan is a document in (§1). */
  readonly note?: string;
  /** A bold row under the title in the warn ink: what taking the card costs — its reach and whether it can be
   *  undone (§4a S5). The reference's own `Tip:` row, spent on the one line nobody may skip. */
  readonly risk?: string;
  /** Quiet lines under the title: what the dialog is for, wrapped to its width. */
  readonly description?: string;
  /** The chips under the title, and which of them is open: the settings' sections, the picker's roles. */
  readonly sections?: readonly string[];
  readonly section?: number;
  /** The content rows, cell by cell — the grammar's own (`dialog.ts options`, `about`), or a report's. */
  readonly cells: readonly (readonly Cell[])[];
  /** The row the dialog is on, for the window alone: a list longer than the room keeps it in view. */
  readonly at?: number;
  /** The keys it answers, as one quiet legend row joined by ` · `, primary first: a narrow dialog cuts it
   *  from the right by whole keys. */
  readonly keys?: readonly Key[];
  /** The words and the keys with no blank row over or between them: a sheet that is only a few rows. */
  readonly tight?: true;
  /** A line you type into, under the head's blank row. */
  readonly input?: string;
  /** The editor's insertion point; a simple append-only field defaults to its end. */
  readonly inputCursor?: number;
  readonly inputSelection?: { readonly from: number; readonly to: number } | null;
  /** The input's visible rows, bounded by the space the dialog has. */
  readonly inputRows?: number;
  /** What the empty line says instead, quiet: a prompt with nothing in it and nothing to say about itself is a
   *  prompt you have to guess at (§5). */
  readonly placeholder?: string;
  /** The mark before the line you type into, where it is not the prompt's `❯`: a search wears `⌕`, so the line you
   *  type and the row the bar is on are never two `❯` on one screen (the settings dialog, 2026-10-01). */
  readonly inputMark?: string;
  /** Rows held **under** the content window and never scrolled out of it: a card's answers. A plan long enough to
   *  scroll pushed its own three answers off the bottom, and the owner read a card with nothing to press
   *  (2026-09-16). They are content rows to the pointer — their `picks` follow the content's, index by index —
   *  and chrome to the window, which is sized around them. */
  readonly pinned?: readonly (readonly Cell[])[];
  /** The pick Enter takes among the pinned rows: the answer a card too tall for its room keeps drawn (`card-fit.ts`). */
  readonly field?: { readonly row: number; readonly column: number; readonly cols: number; readonly caret: { readonly row: number; readonly column: number } }; /** The own-words row being typed in: its first content row, the column its words start at, what they wrap to, and its caret. */
  readonly waits?: string; /** What a card says while its keys are still your line's (`card-fit.ts waiting`). */
  readonly bar?: number;
  /** How far down its own content this dialog is scrolled (§1, §6). Present means **it scrolls**: the window is
   *  held to the room, a bar appears in the last column the moment it overflows, and the wheel, `↑↓` and the
   *  page keys move it. Absent means the dialog is as tall as its content and always was. */
  readonly scroll?: number;
  /** Drawn at the whole width it was laid out to, never narrowed to its widest words: a document read for a
   *  while — the plan between its `╌╌╌` rules, a report — keeps one width as it scrolls (`cockpit-dialog.ts`). */
  readonly whole?: true;
  /** The same dialog on its other tabs — the model picker's roles: its box is as wide as the widest of them, so it
   *  keeps one width as Tab walks them (`cockpit-dialog.ts modalBox`). */
  readonly alike?: readonly Modal[];
  /** What each content row **stands for**, as the number the dialog's own keys use — the choice, the profile,
   *  the folder — or null for a row that is nobody's: a consequence line, a path, a blank. Absent means the rows
   *  are the list itself, one for one. The pointer reads it (M1): a dialog that draws a line under the row you
   *  are on moves every row after it, and a press counted off the layout instead of off this answered for the
   *  neighbour of the row it landed on (the owner, 2026-09-14). */
  readonly picks?: readonly (number | null)[];
  /** Drawn as glass over the bar's gauge it opened from, not centred in a box (task row 115, `glass-box.ts`): the card of
   *  what an agent has left, which belongs to the word you pressed. Its rows come laid out whole, title and legend in. */
  readonly glass?: true;
  /** **A card, in the tray** (the owner, 2026-10-14): it grows up out of the composer — the composer's glass is its foot —
   *  as wide as the composer, its title in the state's colour (`glass-box.ts drawTray`). Its rows are
   *  the dialog's own, unchanged. */
  readonly tray?: true; /** The ink of the mark before a card's title; absent, the one of a card that asks leave. */ readonly mark?: Ink; /** What `risk` says cannot be undone: the one line of a card in the warn ink. */ readonly risky?: true;
  /** Drawn as `+`'s glass capsule (`capsule-box.ts`): a bar over the middle of the screen whose panel grows out of it,
   *  its status line under the glass, and what each part of a row stands for. */
  readonly capsule?: Capsule;
};
/** The menu a right-click opens on the row under the pointer: a box where the pointer was, and nothing else on
 *  screen changes. herdr draws one and the brief names none; the capture is the territory. */
export type Menu = { readonly at: { readonly x: number; readonly y: number }; readonly items: readonly string[]; readonly width?: number; /** The row the pointer opened on, filled with the accent. */ readonly highlighted?: number };
/** A row of the mobile header: what you are on, what is running, and the one hint that fits beside them. The
 *  first row carries the same state mark the sidebar would have. */
export type Header = { readonly mark?: State; readonly left: string; readonly mid?: string; readonly right?: string };

/** The third pane (§B8). It is **contextual, not permanent**: on `front` there are two panes, and the moment a
 *  worker or a task is selected this one opens by itself on that task's live diff. `^A d` pins it open or closed
 *  instead, and says so in its own title. */
export type Diff = {
  /** The task the change belongs to — the title is `diff · #n`, never a file name: the pane is the whole change,
   *  and which files it touches is the first thing inside it. */
  readonly task: string;
  readonly hunks: readonly ReviewHunk[];
  /** Every changed file and the ones whose hunks are whole (`live.ts DiffView`); absent, the hunks are all. */
  readonly files?: readonly DiffFile[];
  /** Its lock files, out of `files` and every count (`live.ts DiffView`). */
  readonly quiet?: readonly DiffFile[];
  readonly loaded?: readonly string[];
  readonly fileErrors?: Readonly<Record<string, string>> | undefined;
  /** Which files are unfolded (`diff.ts`): a press on a file's row opened it. Absent, every file is folded. */
  readonly folds?: DiffFolds;
  readonly focused?: boolean;
  readonly back?: number;
  /** Columns the code is slid out past the left edge (2026-09-25, `diff-slide.ts`): held, where it is drawn,
   *  inside how far the widest line in view runs past the field. Absent, nothing is slid. */
  readonly left?: number;
  /** `^A d` is holding it open or closed rather than the selection deciding. */
  readonly pinned?: boolean;
  /** The folder the change is in (T18 row 7): a `path:line` in the pane links to the file there. */
  readonly repoPath?: string;
  /** The text selected in the pane (T18 row 7), as the panes carry it. */
  readonly selection?: Pane['selection'];
  /** The task has landed (2026-09-25): nothing is being watched any more, so an empty pane says so rather than
   *  `watching` — for the moment its branch is being read, or where the branch is gone. */
  readonly merged?: boolean;
  /** The task's clock has stopped — done, failed, merged, paused — so nothing will be written to watch for (task
   *  row 62): an empty pane is `reading` while git has not answered for it yet, and `empty` once it answered none. */
  readonly ended?: 'reading' | 'empty' | 'unread';
  /** Why the change could not be read, where `ended` is `unread`. */
  readonly unread?: string;
  /** Its branch and where it lands, quiet after the title (task row 123, `worker-name.ts landingAside`). */
  readonly aside?: readonly string[];
  /** What the change will be before there is any (S205): drawn under `watching`. */
  readonly planned?: { readonly files: readonly string[]; readonly base: string };
};

/** What an empty diff says, with the `·` blinking slowly — the only motion on the screen (§B8). */
const WATCHING = ['no changes yet ', '·', ' watching'] as const;
const watchingLine = (ink: Ink): readonly Cell[] => [
  c(ink, WATCHING[0]),
  { ...c(ink, WATCHING[1]), paint: { blink: true } },
  c(ink, WATCHING[2]),
];

/** What an empty diff pane says (task row 62, 2026-10-04): `d` on the dry run's finished #1 said `no changes yet ·
 *  watching` for a moment, then `2 files · +2 −1` — a change claimed missing while it was only being read. A task
 *  whose clock has stopped says `reading the diff…` until git answers, `merged` where it landed, `no changes` where
 *  git answered nothing; only a running task is `watching`. */
const emptyLine = (d: Diff, ink: Ink): readonly Cell[] => {
  // Merged first: a merged task whose read failed still says where its work went (the R20 review).
  if (d.merged === true) return [c(ink, 'merged')];
  if (d.ended === 'reading') return [c(ink, 'reading the diff…')];
  if (d.ended === 'unread') return [c(ink, `no diff — ${d.unread ?? ''}`)];
  return d.ended === 'empty' ? [c(ink, 'no changes')] : watchingLine(ink);
};

/** An empty diff's rows: its one line, and — while it is still `watching` — what the change is planned to be (S205). */
export const emptyRows = (d: Diff, cols: number, ink: Ink = inkOf('subtext0')): readonly (readonly Cell[])[] => {
  const planned = d.merged === true || d.ended !== undefined ? undefined : d.planned;
  return [emptyLine(d, ink), ...(planned === undefined ? [] : plannedRows(planned, cols))];
};

export type View = {
  readonly id: string;
  readonly name: string;
  readonly sidebar: Sidebar;
  readonly tabs: TabBar;
  readonly panes: readonly Pane[];
  readonly tree: Node;
  readonly diff?: Diff;
  /** The board, where the diff would be, on the Briefy tab (2026-09-24): the two never stand together. */
  readonly board?: Board;
  readonly boardOwner?: string;
  /** The board's cached attention count while folded; worker diff rails carry no board badge. */
  readonly boardNeedsYou?: number;
  /** What just happened, each on its own clock, over content in its corner (`dock-above.ts`). */
  readonly toasts?: readonly Toast[];
  readonly modals?: readonly Modal[];
  readonly menu?: Menu;
  readonly boardMenu?: { readonly sheet: RowMenuSheet; readonly look: Look };
  /** The docked supervisor at the foot of the work area, with the one composer and the status line inside it
   *  (P6). Absent on a recorded state, which is what leaves the goldens the panes they were captured with —
   *  and `geometry.dock` is the row count `layout()` takes off the work area for it. */
  readonly dock?: Dock;
  /** Frames left of each region's scroll mark's light, by the region's id (`scroll.ts GLOW`): it was just
   *  scrolled. Absent on a recorded state, where every mark is at rest. */
  readonly glow?: Readonly<Record<string, number>>;
  readonly cols?: number;
  readonly rows?: number;
  readonly geometry?: Geometry;
  /** The two header rows the mobile shape shows instead of a sidebar. */
  readonly header?: readonly Header[];
  /** The pointer's hold on the drag handles (T20): which grip it is over, and which it is dragging. Absent on a
   *  recorded state — every grip at rest. */
  readonly handles?: Handling;
};

const COCKPIT_IDS: readonly string[] = ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8', 'K9', 'K10'];
/** A cockpit screen is machine-drawn like the floor's, so its spec rows are recorded rather than hand-set. */
export const isCockpit = (id: string): boolean => COCKPIT_IDS.includes(id);

/** A terminal narrower than its own program is a program drawing outside its pane. */
const PANE_MIN_ROWS = 5;

/** The size the selected worker's own terminal is set to: the work pane's field, exactly. One function, because
 *  the daemon runs `stty` on the program's own tty from it — the one geometry number on the cockpit with a
 *  consequence outside Briefy, and the one that must never be computed twice. */
export const workPaneSize = (o: { readonly rows: number; readonly columns: number; readonly sidebarWidth?: number; readonly collapsed?: boolean; /** Whether the diff pane is on screen: it takes better than a third of the surface, so a worker told the width without it is told sixty columns more than its pane has (found by driving it, R27). */ readonly diff?: boolean; /** The diff's dragged columns (T20): the pane beside it is told the width the drag left it. */ readonly diffWidth?: number; /** Whether the diff is folded to its rail instead (T15): one column the pane does not have. */ readonly rail?: boolean; /** How many rows the docked supervisor has taken off the work area (P6). */ readonly dock?: number; /** The pane it is drawn in, when the tab is split: its rectangle in the drawn tree, not the whole work area. */ readonly pane?: { readonly tree: Node; readonly id: string } }): { readonly cols: number; readonly rows: number } => {
  const r = layout(o.columns, o.rows, { ...(o.sidebarWidth === undefined ? {} : { sidebarWidth: o.sidebarWidth }), ...(o.collapsed === undefined ? {} : { collapsed: o.collapsed }), ...(o.diffWidth === undefined ? {} : { diffWidth: o.diffWidth }), diff: o.diff === true, rail: o.rail === true, dock: o.dock ?? 0 });
  // The pane's field, not the region's. A worker's screen is a **vendor** pane and gets everything inside the
  // border with no column of air (§0) — and the dock is under the whole tree (P6), so what it takes comes off
  // the work area rather than off this pane: `layout()` has already subtracted it by the time this reads `work`.
  //
  // **The dock at rest, never as drawn** (§5, P6): `stty` is the one geometry number with a consequence outside
  // Briefy, and a draft must not resize a running program on the way. The dock's height is a number the owner
  // drags and the draft grows *inside* it, so this moves once, when the drag settles.
  const at = o.pane === undefined ? r.work : (paneRects(o.pane.tree, r.work).find((p) => p.id === o.pane?.id)?.rect ?? r.work);
  return { cols: Math.max(1, at.w - VENDOR_CHROME), rows: Math.max(PANE_MIN_ROWS, at.h - BORDERS) };
};

/** The size `briefy screens` draws the cockpit at, and what its goldens are recorded at. */
export const COCKPIT_COLUMNS = 120;
export const COCKPIT_ROWS = 40;

const BORDER = 1;
const BORDERS = BORDER + BORDER;

/** The diff pane's document as drawn into `rect` (`diff.ts`): the one layout the pane, the wheel's room and the
 *  hit test all read (R7), at the field the pane draws its rows in — `paneField`, the box less its air and the
 *  bar's column. It was laid out to the box less its borders alone, two columns wider than the field, so every
 *  file's counts ran under the bar and `+1657` drew as `+1` (the owner's capture, 2026-09-16). */
const docIn = (d: Diff, rect: Rect): DiffDoc => diffDoc(d.hunks, { width: Math.max(1, paneField(rect)), task: d.task, folds: d.folds ?? NO_FOLDS, fileErrors: d.fileErrors, quiet: d.quiet, ...(d.files === undefined ? {} : { files: d.files, loaded: d.loaded ?? [] }), ...(d.repoPath === undefined ? {} : { repoPath: d.repoPath }) });
/** …with its lines' code slid as far as the pane slides it (`diff-slide.ts`): the frame, the copy of a selection
 *  and the hit test read the rows the pane drew. */
export const diffDocIn = (d: Diff, rect: Rect): DiffDoc => {
  const doc = docIn(d, rect);
  const { left } = slideIn(doc, { back: d.back ?? 0, left: d.left ?? 0 }, rect);
  return left === 0 ? doc : { ...doc, lines: doc.slid(left) };
};

/** Where the diff's code stands sideways in `rect`, and the columns a line's code has there: what the wheel and
 *  the arrows are held inside (`Room.wide`) and what the thumb draws — one reading of the pane (R7). */
export const diffSlideIn = (d: Diff, rect: Rect): Slide & { readonly code: number } => {
  if (d.hunks.length === 0 || rect.w <= 0) return { left: 0, wide: 0, code: 0 };
  const doc = docIn(d, rect);
  return { ...slideIn(doc, { back: d.back ?? 0, left: d.left ?? 0 }, rect), code: doc.code };
};
/** One object, so a pane with no folds set is the same document from one frame to the next. */
const NO_FOLDS: DiffFolds = {};

/** The diff pane, as a pane like any other: same border rules, the task in the title and how much of the change
 *  is on screen right-aligned in the top border. **The change, and nothing else** — a card is the dialog (§6).
 *  Each file's row folds its change to the pointer and each hunk's head names its file (slice #2): a press on
 *  the head reaches the worker's own edit of that file, the reverse of the file row's jump here, through the
 *  same rows this pane drew. */
export const diffPane = (d: Diff, rect: Rect): Pane => {
  const empty = emptyChange(d);
  const body = empty ? { lines: emptyRows(d, paneField(rect)), heads: [], hits: [] } : diffDocIn(d, rect);
  const pane: Pane = {
    id: 'diff',
    // `diff · #4` on a task, `diff · g1` on a goal, and just `diff` when the pane is pinned open with nothing selected:
    // `#` with nothing after it is a number that never arrived (found by driving it, R27).
    title: d.task === '' ? 'diff' : `diff · ${workLabel(d.task)}`,
    ...(d.pinned === true ? { note: 'pinned' } : {}),
    ...(d.aside === undefined ? {} : { aside: d.aside }),
    focused: d.focused === true,
    back: d.back ?? 0,
    // A **document**, not a terminal: it opens at its summary and is read downwards (§3).
    anchor: 'top',
    lines: body.lines,
    ...(empty ? {} : { hits: body.hits }),
    ...(d.selection === undefined ? {} : { selection: d.selection }),
  };
  return empty ? pane : { ...pane, counter: counterOf(pane, rect, { heads: body.heads, of: d.hunks.length }) };
};

/** `n/m` — **the hunks whose head row is in view**, over how many there are. It used to be a constant three,
 *  which is what a pane that never scrolled could honestly say; now it is read off the window the pane draws,
 *  through the same `paneRoom` and `topOf` that drew it (R7). */
const counterOf = (p: Pane, rect: Rect, o: { readonly heads: readonly { readonly at: number }[]; readonly of: number }): string => {
  const room = paneRoom(p, rect);
  const top = topOf({ total: p.lines.length, shown: room, back: p.back ?? 0, anchor: 'top' });
  const inView = o.heads.filter((h) => h.at >= top && h.at < top + room).length;
  return `${String(inView)}/${String(o.of)}`;
};

/** Where the diff's fold control is, in the rectangle `layout()` gives the diff (T15): open, `»` on the pane's
 *  last row one column in from its right edge — the cell the sidebar's own `«` takes at its edge; folded, `«`
 *  on the last row of the one-column rail. One arithmetic for the frame and the hit test (R7), as the
 *  sidebar's `collapseColumn` is for its glyph: a click on the glyph is a click on the cell that was drawn. */
export const foldGlyphAt = (diff: Rect, o: { readonly folded: boolean }): { readonly x: number; readonly y: number } => ({ x: o.folded ? diff.x : diff.x + diff.w - BORDERS, y: diff.y + diff.h - BORDER });

/** The pane in the diff's rectangle: the diff — or the board, which stands there on the Briefy tab and folds and unfolds
 *  the same way — or none. One reading for the frame and the hit test (R7). */
export const besidePane = (v: View, rect: Rect): Pane | null => {
  if (v.diff !== undefined) return diffPane(v.diff, rect);
  if (v.board === undefined) return null;
  const pane = boardPane(v.board, rect);
  return v.boardOwner === undefined || v.boardOwner === pane.id ? pane : { ...pane, id: v.boardOwner };
};

const RAIL_NEEDS_ROW = 1;
const RAIL_COUNT_ROW = 2;

/** Keep the one-column rail: multi-digit counts read downwards, never into the work pane or over the foot. */
const drawRailNeeds = (canvas: Canvas, count: number, rect: Rect): void => {
  if (count <= 0 || rect.h <= RAIL_NEEDS_ROW + BORDER) return;
  canvas.glyph(rect.x, rect.y + RAIL_NEEDS_ROW, { ink: 'fail', text: GLYPH.needsYou });
  const digits = String(count);
  const room = rect.h - RAIL_COUNT_ROW - BORDER;
  for (let i = 0; i < Math.min(digits.length, room); i += 1) {
    canvas.glyph(rect.x, rect.y + RAIL_COUNT_ROW + i, { ink: inkOf('subtext0'), text: i === room - 1 && digits.length > room ? '+' : digits.charAt(i) });
  }
};

/** The diff beside the work area: the pane when it is open, and the fold control last, over the pane's own
 *  bottom border — `»` — or on the one-column rail a folded pane leaves — `«` — in the sidebar's ink: the
 *  sidebar's two glyphs turned round, each pointing the way the pane goes (`cockpit-sidebar.ts`, T15). No rail at all where nothing is selected,
 *  because there is nothing to unfold to; and nothing where the rectangle has no room for a glyph. */
/** A region with the light its scroll mark has left, if it was just scrolled (`scroll.ts GLOW`). */
const lit = <T extends { readonly glow?: number }>(v: View, id: string, region: T): T => {
  const glow = v.glow?.[id];
  return glow === undefined ? region : { ...region, glow };
};

const drawDiff = (canvas: Canvas, v: View, rect: Rect): void => {
  if (rect.w <= 0 || rect.h <= 0) return;
  const pane = besidePane(v, rect);
  if (pane !== null) drawPanes(canvas, { pane: pane.id }, rect, { panes: [lit(v, pane.id, pane)] });
  slideOn(canvas, v, rect);
  if (pane === null && v.geometry?.rail !== true) return;
  if (pane === null) drawRailNeeds(canvas, v.boardNeedsYou ?? 0, rect);
  const at = foldGlyphAt(rect, { folded: pane === null });
  canvas.glyph(at.x, at.y, { ink: inkOf('accent'), text: pane === null ? RIGHT_FOLD_GLYPHS.unfold : RIGHT_FOLD_GLYPHS.fold });
};

/** The diff's sideways thumb on its bottom border (`diff-slide.ts`), where there is a diff drawn at all. */
const slideOn = (canvas: Canvas, v: View, rect: Rect): void => {
  const d = v.diff ?? wholeChanges(v.board);
  if (d !== null) drawSlide(canvas, rect, { ...diffSlideIn(d, rect), focused: d.focused === true });
  else if (v.board?.tab === 'changes') drawSlide(canvas, rect, boardPreviewSlide(v.board, rect));
};

/** Where the mobile header's own rule falls: ten columns from the right, which is what the 50x20 capture shows
 *  and what leaves room for the one hint beside it. */
const HEADER_RIGHT = 10;

/** The mobile shape's two header rows: where you are and what is running on the left, what that costs on the
 *  right, and a rule between them.
 *
 *  **Neither half wears a ground** (2026-11-28, the tab strip's fault: `cockpit-tabs.ts`). They were two — the
 *  panel's on the left, the sunken one from the rule rightwards — and the header is the screen's top rows from edge
 *  to edge: a terminal that paints its padding with the edge cells' own ground carried both bands up and out into
 *  it. What told the hint from the header was the change of ground, so the rule between them is the one that is
 *  meant to be seen now (`surface1`, the sidebar's divider), where it was the terminal's own colour. */
const headerRows = (canvas: Canvas, lines: readonly Header[], rect: Rect): void => {
  const split = Math.max(0, rect.w - HEADER_RIGHT);
  for (const [i, line] of lines.slice(0, rect.h).entries()) {
    const y = rect.y + i;
    const mark = line.mark === undefined ? [] : [markOf(line.mark), c('plain', ' ')];
    const name = i === 0 ? bold(c(inkOf('text'), line.left)) : c(inkOf('overlay1'), line.left);
    canvas.put(rect.x + BORDER, y, [...mark, { ...name, text: takeCells(name.text, Math.max(0, split - BORDERS - mark.length)) }], split);
    const mid = line.mid ?? '';
    if (mid !== '') canvas.put(rect.x + split - mid.length - BORDER, y, [c(inkOf('overlay1'), mid)], mid.length);
    canvas.glyph(rect.x + split, y, { ink: inkOf('surface1'), text: '│' });
    const right = line.right ?? '';
    if (right !== '') canvas.put(rect.x + split + BORDERS, y, [bold(c(inkOf('text'), right))], rect.w - split);
  }
};

/** The sidebar and the tab bar: a row of the sidebar carries its ground on the row rather than on its cells, so
 *  the ground is laid first or a selected entry loses its block. */
const drawChrome = (canvas: Canvas, v: View, rects: Rects): void => {
  const sidebar = { ...v.sidebar, collapsed: v.geometry?.collapsed === true };
  canvas.ground(rects.sidebar, groundOf('sidebarBg'));
  for (const [i, r] of sidebarRows(sidebar, rects.sidebar).entries()) {
    // The ground stops before the last column: that one is the sidebar's own rule and the drag handle, and a
    // focused row that painted over it broke the line down the sidebar's edge.
    canvas.ground({ x: rects.sidebar.x, y: rects.sidebar.y + i, w: Math.max(0, rects.sidebar.w - 1), h: 1 }, r.surface);
    canvas.put(rects.sidebar.x, rects.sidebar.y + i, r.cells, rects.sidebar.w);
    // The hit stops at the sidebar's last column: a click on the pane beside it is the pane's, not this row's.
    if (r.hit !== undefined) canvas.hit(rects.sidebar.y + i, { ...r.hit, span: { from: rects.sidebar.x, to: rects.sidebar.x + rects.sidebar.w } });
  }
  // The strip stands on no ground, as the sidebar and the panes do: it is the screen's top row (`cockpit-tabs.ts`).
  canvas.ground(rects.tabbar, groundOf('sidebarBg'));
  for (const r of tabRows(v.tabs, rects.tabbar)) canvas.put(rects.tabbar.x, rects.tabbar.y, r.cells, rects.tabbar.w);
};

/** The work area, the dock at its foot, and the diff beside them when there is one. A lone work pane next to a
 *  diff is still two panes on screen, so both are bordered: the border rule counts what you can see, not what
 *  the tree holds.
 *
 *  The composer and the status line are **inside the dock** (P6), which is the work area's full width and the
 *  last thing above its bottom edge. A worker pane is then a picture with no input affordance at all: whatever
 *  it draws — the worker's own terminal, or Briefy's rendering of a headless one — there is nothing in it to
 *  type into, which is what every orchestrator that shows a terminal at all does. */
const drawSurface = (canvas: Canvas, v: View, rects: Rects): { readonly caret: Caret | null; readonly composerRow: number | null } => {
  const drawn = drawPanes(canvas, v.tree, rects.work, { panes: v.glow === undefined ? v.panes : v.panes.map((p) => lit(v, p.id, p)) });
  drawDiff(canvas, v, rects.diff);
  // The `/` menu is laid out above the composer; notices are drawn over content after the surface.
  const dock = v.dock === undefined || rects.dock.h <= 0 ? null : drawDock(canvas, lit(v, DOCK_ID, v.dock), rects.dock, aboveOf(v));
  // A card's own row first, then a worker's cursor: whichever says where the next key goes.
  return { caret: trayCaretIn(v, { cols: canvas.cols, rows: canvas.rows }) ?? drawn.caret ?? dock?.caret ?? null, composerRow: dock?.row ?? null };
};

/** Everything that floats: the top dialog and the context menu. Says whether the caret is taken — the caret the
 *  surface drew would blink through them. The `/` menu on top of the stack floats nowhere — the dock drew it
 *  above the composer — so it takes nothing. **A card keeps the caret it does not cover**: it is answered in
 *  words on the composer's line (`addressedCard`), and its tray stands on that line, never over it (`glass-box.ts`),
 *  so the line you type your answer on keeps its cursor. Any other dialog has the keys itself, and takes it. A tray
 *  whose card has gone is drawn shrinking until its glass is back in the composer. */
const drawOverlays = (canvas: Canvas, v: View, rects: Rects, caret: Caret | null): boolean => {
  const top = v.modals?.at(-1);
  const box = drawFloating(canvas, top, floatsIn(canvas, v, rects));
  const blocked = box === null ? [] : [box];
  if (top?.kind === 'menu' && v.dock !== undefined) blocked.push(aboveRect(v.dock, rects.dock, aboveOf(v)));
  if (v.menu !== undefined) blocked.push(menuRect(v.menu, { cols: canvas.cols, rows: canvas.rows }));
  drawNotices(canvas, v, rects, blocked);
  const menu = drawContextMenus(canvas, v, rects);
  return menu || (box !== null && !keepsCaret(top, box, caret));
};
const drawContextMenus = (canvas: Canvas, v: View, rects: Rects): boolean => {
  if (v.menu !== undefined) drawMenu(canvas, v.menu);
  if (v.boardMenu !== undefined) drawRowMenu(canvas, paneInner(rects.diff, { bleed: true }), v.boardMenu.sheet, v.boardMenu.look);
  return v.menu !== undefined || v.boardMenu !== undefined;
};

/** Notices stay on the existing status bar while a terminal is displayed. */
const drawNotices = (canvas: Canvas, v: View, rects: Rects, blocked: readonly Rect[]): void => {
  const offer = v.dock === undefined || v.dock.collapsed === true ? null : choiceRect(v.dock, rects.dock, aboveOf(v));
  drawToasts(canvas, unsaidToasts(v, rects.dock), noticeRect(v, rects), offer === null ? blocked : [...blocked, offer]);
};

const unsaidToasts = (v: View, rect: Rect): readonly Toast[] => {
  const d = v.dock;
  if (d === undefined || d.collapsed === true || d.held === true) return v.toasts ?? [];
  const room = paneRoom(dockPane(d, rect, aboveOf(v)), rect);
  const end = Math.max(0, d.lines.length - (d.back ?? 0));
  const shown = room === 0 ? [] : d.lines.slice(Math.max(0, end - room), end);
  return unsaid(v.toasts ?? [], shown, { atEnd: (d.back ?? 0) === 0 });
};

const noticeRect = (v: View, rects: Rects): Rect & { readonly quiet?: boolean } => {
  if (v.dock?.held === true || v.panes.some((p) => p.vendor === true)) return statusNoticeRect(v.dock, rects.dock);
  const d = v.dock;
  const work = paneRects(v.tree, rects.work).at(-1)?.rect ?? rects.work;
  const at = work.h > BORDERS ? work : rects.dock;
  const bottom = at === work || d === undefined ? at.y + at.h - BORDER : composerRect(d, at).y - (d.tray ?? 0);
  return { x: at.x + BORDER, y: at.y + BORDER, w: Math.max(0, at.w - BORDERS), h: Math.max(0, bottom - at.y - BORDER) };
};

/** Read the bar's actual row, including a folded or risen composer, without changing any geometry. */
const statusNoticeRect = (d: Dock | undefined, rect: Rect): Rect & { readonly quiet: true } => {
  if (d === undefined) return { ...rect, h: 0, quiet: true };
  const at = composerRect(d, rect);
  const { draft, bar } = composerShape(d.strip, at, composerFit(d, rect));
  return { x: draft.x, y: bar, w: draft.w, h: Math.min(1, at.h), quiet: true };
};

/** Where what floats is laid out — asked only where something does, a dialog or a tray still shrinking: a frame at rest
 *  lays nothing out for it. */
const floatsIn = (canvas: Canvas, v: View, rects: Rects): Where | null =>
  v.modals?.at(-1) === undefined && (v.dock?.tray ?? 0) <= 0 ? null : whereOf(rects, { cols: canvas.cols, rows: canvas.rows }, v.dock ?? null);

/** The dialog on top — not the `/` menu, which the dock drew — over a tray whose card has gone, drawn as far as it has
 *  still to shrink back into the composer (`engine/motion.ts`). Says where the dialog is, for the caret. */
const drawFloating = (canvas: Canvas, top: Modal | undefined, where: Where | null): Rect | null => {
  if (where === null) return null;
  if (top?.tray === undefined && where.tray !== undefined && where.tray.shown > 0) drawTray(canvas, null, where.tray);
  return top === undefined || top.kind === 'menu' ? null : drawModal(canvas, top, where);
};

/** A card keeps the caret its tray leaves uncovered — your line's — and the one in its own row. */
const keepsCaret = (top: Modal | undefined, box: Rect, caret: Caret | null): boolean => (top?.id === 'card' || top?.tray !== undefined) && caret !== null && (top.field !== undefined || !within(box, caret));

const AT_REST: Handling = { over: null, held: null };

/** The cockpit, whole. Every region is written onto one canvas and the canvas is read back as rows, so the
 *  engine's differ sees the same shape it sees from every other screen. */
export const cockpitScreen = (v: View): Screen => {
  const cols = v.cols ?? COCKPIT_COLUMNS;
  const rows = v.rows ?? COCKPIT_ROWS;
  const rects = layout(cols, rows, { ...v.geometry, diff: besideOpen(v) });
  const canvas = canvasOf(cols, rows, groundOf('sidebarBg'));
  if (rects.header.h > 0) headerRows(canvas, v.header ?? [], rects.header);
  else drawChrome(canvas, v, rects);
  const { caret, composerRow } = drawSurface(canvas, v, rects);
  // The handles go on last of the surface, over the rules the regions drew, and under whatever floats.
  drawGrips(canvas, gripsOf(v, rects), v.handles ?? AT_REST);
  const covered = drawOverlays(canvas, v, rects, caret);
  // Nothing unasked floats over the pane while a worker holds the keys, and a dialog you open over it takes them
  // (`modal-stack.ts overTerminal`), so a caret under an overlay is a caret the overlay has taken: it is dropped
  // rather than left blinking through a dialog.
  return { id: v.id, name: v.name, rows: canvas.rowsOut(), ...(caret === null || covered ? {} : { caret }), ...(composerRow === null ? {} : { composerRow }) };
};
