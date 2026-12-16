// What the pointer is over, in the cockpit (the herdr brief, "Mouse"). Pure: a column, a row and the frame's
// own view model in, a target out. Nothing here moves anything.
//
// It resolves against the same functions that drew the frame — `layout`, `paneRects`, `headerRowsAt`,
// `tabColumnsOf` — rather than against an arithmetic copy of them, so a click can never land somewhere the
// frame did not put a thing (the mistake E35 exists for on the floor).
import { firstRowOf, halfRowsAt, headerRowsAt, NEW_WORD, pitchOf, REPOS_HALF, windowRowsOf, WORKERS_HALF, type Half } from './cockpit-sidebar.js';
import { contentIndexAt, hereAt, paneInner, paneRects, splitEdges, titleSpan, titleTabAt, type Pane, type SplitEdge } from './cockpit-panes.js';
import { closeAt } from './pane-close.js';
import { BOARD_TABS, type BoardTab } from '../cockpit-tree.js';
import { inSpan, type RowHit } from '../paint/model.js';
import { composerShape } from './cockpit-strip.js';
import { composerFit, composerRect, DOCK_ID, dockPane } from './cockpit-dock.js';
import { aboveOf } from './dock-above.js';
import type { BarItem } from './cockpit-bar.js';
import { AGENTS_HIT, EXIT_HIT, GEAR_HIT, SCROLL_LEFT_HIT, SCROLL_RIGHT_HIT, stripScrollBy, tabColumnsOf } from './cockpit-tabs.js';
import { besideOpen, layout, type Rect, type Rects } from './layout.js';
import { besidePane, diffPane, foldGlyphAt } from './cockpit.js';
import { footAt } from './sidebar-foot.js';
import { countSpans, countsOf, crewEntries, crewEntryAt, type CrewEntry, type CrewFilter } from './sidebar-crew.js';
import { gripAt, gripsOf } from './grips.js';
import type { Edge } from '../edges.js';
import { menuRect, modalHit, type ModalAt } from './cockpit-dialog.js';
import type { View } from './cockpit.js';
import { rowMenuLayout } from './row-menu.js';

export type Target =
  /** A repo or a worker row, by its index within its own half. */
  | { readonly kind: 'repo'; readonly index: number }
  | { readonly kind: 'worker'; readonly index: number }
  /** A count on the workers header (2026-10-16): the crew shows its rows alone, and a second press shows every row. */
  | { readonly kind: 'crewCount'; readonly count: CrewFilter | null }
  /** The crew's `▸ n settled` row: it opens, and shuts again. */
  | { readonly kind: 'settledFold' }
  | { readonly kind: 'tab'; readonly id: string }
  /** `≡ settings` — at the sidebar's foot, or the strip's right where the foot has no room: the settings dialog
   *  (2026-10-01). Its own kind rather than a `tab` id, so a press on it is never read as selecting a tab — and it
   *  opens over a room without leaving it, as `+` does. */
  | { readonly kind: 'gear' }
  /** `▸ agents` beside it (2026-10-05): the form on your own agents. Its own kind for the same reason as the gear. */
  | { readonly kind: 'agents' }
  /** `✕ exit` at the strip's very right (2026-10-05): Briefy stopped, every agent with it. */
  | { readonly kind: 'exit' }
  /** The strip's `<` or `>` (2026-10-05): where it stands once scrolled a tab that way. */
  | { readonly kind: 'stripScroll'; readonly to: number }
  | { readonly kind: 'pane'; readonly id: string }
  /** A worker pane's `✕` (`pane-close.ts`): that pane closes, whichever holds the keys. */
  | { readonly kind: 'paneClose'; readonly pane: string }
  /** The sidebar's last column. `handle` says the press is on its grip — the three cells that drag it (T20);
   *  the rest of the column is the rule, and a press there moves nothing. */
  | { readonly kind: 'sidebarEdge'; readonly handle: boolean }
  /** The row between the two halves: drag it to move the split. */
  | { readonly kind: 'divider' }
  /** A border between two panes. Which split, by its direction and its path from the root, and the rectangle it
   *  divides (slice #2); `handle` says the press is on its grip, the only part of it that drags (T20). */
  | { readonly kind: 'splitBorder'; readonly dir: SplitEdge['dir']; readonly path: SplitEdge['path']; readonly rect: Rect; readonly handle: boolean }
  /** The diff pane's left border (T20): its grip drags the pane's width; the rest of the column is the rule. */
  | { readonly kind: 'diffEdge'; readonly handle: boolean }
  /** A row of a pane's own content: which pane, and what the row that was drawn there stands for (slice #2). */
  | { readonly kind: 'paneRow'; readonly pane: string; readonly hit: RowHit }
  /** A pane's `here` row (`cockpit-panes.ts`): the turn you are reading; a press puts its first row at the top. */
  | { readonly kind: 'paneHere'; readonly pane: string; readonly turn: number }
  | { readonly kind: 'collapse' }
  /** The diff pane's `»` on its last row, and the `«` on the rail a folded one leaves at the surface's right
   *  edge (T15): each is what `^A d` does, as the sidebar's `«` and `»` are what `^A b` does. */
  | { readonly kind: 'diffFold' }
  | { readonly kind: 'diffUnfold' }
  | { readonly kind: 'boardTab'; readonly tab: BoardTab }
  /** The dock's own top border (P6); its grip drags the supervisor against the panes, the rest of the row moves
   *  nothing (T20). */
  | { readonly kind: 'dockEdge'; readonly handle: boolean }
  /** The dock's title: a click on it folds it to its composer line, and folds it back. */
  | { readonly kind: 'dockTitle' }
  /** ` new` on the repos half's own footer: the machine's folder picker (§C11). */
  | { readonly kind: 'newRepo' }
  /** A row of the menu a right click opened, or the space outside it — which dismisses it and does nothing
   *  else. An overlay takes the pointer before anything beneath it, or a click that means "close this" also
   *  moves the session, focuses a pane, or runs whatever it happened to land on. */
  | { readonly kind: 'menuItem'; readonly item: number }
  | { readonly kind: 'menuBlank' }
  | { readonly kind: 'menuAway' }
  /** A word of the focused pane's action bar (§1): the dial, the gauge, or the hint's word. */
  | { readonly kind: 'bar'; readonly item: BarItem }
  /** A press on the dialog on top, or outside it (M1). **A dialog takes the pointer before anything beneath
   *  it**, as it takes the keyboard: a click on a sidebar row while a card is up must not move the session. */
  | { readonly kind: 'modal'; readonly at: ModalAt }
  /** The line you type into: the row of the draft, the column within it, and **the window it was drawn in** —
   *  the rows it shows and how wide they are, read off the rectangle that drew them, so nothing downstream
   *  measures the composer a second time (R7, M1 (a)). */
  | { readonly kind: 'composer'; readonly row: number; readonly column: number; readonly rows: number; readonly width: number };

/** Two rows an entry, and the blank under it where the half has one (`Half`, §1); the first entry sits under the
 *  header and its own blank. The pitch is the half's own, read from the sidebar rather than recomputed. */
const ENTRY_ROWS = 2;
const HEADER_AND_GAP = 2;

/** Which entry of a half a row falls on, or null for the header, the blank, the gap between two entries, the
 *  footer or empty space. A click on the gap answers nothing: it belongs to neither entry. */
const entryAt = (row: number, from: number, o: { readonly count: number; readonly half: Half }): number | null => {
  const at = row - from;
  const pitch = pitchOf(o.half);
  if (at < 0) return null;
  if (at % pitch >= ENTRY_ROWS) return null;
  const index = Math.floor(at / pitch);
  return index < o.count ? index : null;
};

/** A hairline is a poor thing to aim at (zellij: a one-cell grab is unusable): the border between two panes is
 *  its two cells and one beside each — the column of air the panes keep inside their box, so no row is lost. */
const SLOP = 1;

/** Whether a cell is on this border, or within the slop of it, along its whole length. */
const onEdge = (e: SplitEdge, x: number, y: number): boolean => {
  const along = e.dir === 'beside' ? y >= e.rect.y && y < e.rect.y + e.rect.h : x >= e.rect.x && x < e.rect.x + e.rect.w;
  const across = e.dir === 'beside' ? x : y;
  return along && across >= e.at - 1 - SLOP && across <= e.at + SLOP;
};

/** The row of a pane's own content under the pointer, when it stands for something: the line the pane drew
 *  there, through the window it drew it through (`contentIndexAt`), and the hit that line carries. */
const onRow = (p: Pane | undefined, rect: Rect, x: number, y: number): Target | null => {
  if (p === undefined || p.vendor === true) return null;
  const at = contentIndexAt(p, rect, x, y);
  const hit = at === null ? null : (p.hits?.[at.index] ?? null);
  return hit !== null && at !== null && inSpan(hit, at.column) ? { kind: 'paneRow', pane: p.id, hit } : null;
};

/** What is under the pointer in the panes. Null when it is over nothing that answers. A border **between** two
 *  panes is the split it belongs to; a row that stands for something is that; anything else in a pane — a blank
 *  row, its outer edge, a picture that is the process's own — is the pane. */
const inWork = (v: View, x: number, y: number, work: Rect): Target | null => {
  const hit = paneRects(v.tree, work).find((p) => x >= p.rect.x && x < p.rect.x + p.rect.w && y >= p.rect.y && y < p.rect.y + p.rect.h);
  if (hit === undefined) return null;
  const pane = v.panes.find((p) => p.id === hit.id);
  // The mark is on the pane's own top border, which may be the rule between two panes: it answers before the rule.
  if (pane !== undefined && closeAt(pane, hit.rect, x, y)) return { kind: 'paneClose', pane: hit.id };
  const edge = splitEdges(v.tree, work).find((e) => onEdge(e, x, y));
  if (edge !== undefined) return { kind: 'splitBorder', dir: edge.dir, path: edge.path, rect: edge.rect, handle: false };
  const turn = pane === undefined ? null : hereAt(pane, hit.rect, x, y);
  if (turn !== null) return { kind: 'paneHere', pane: hit.id, turn };
  return onRow(pane, hit.rect, x, y) ?? { kind: 'pane', id: hit.id };
};

/** What is under the pointer in the dock (P6): its top border resizes it, its title folds it, a word of the
 *  status line runs what that word says, and anywhere else moves the keys into the conversation.
 *
 *  The title's columns are the ones the **pane** drew it in (`titleSpan`) — cut in cells, and cut short where
 *  the dock is too narrow to hold the whole name. Measured here instead, in code units and against the whole
 *  of `d.title`, a repo name longer than the dock is wide claimed the entire top rule as its title and the
 *  dock's own edge could not be dragged at all (the R20 review of pass 3). */
const inDock = (v: View, x: number, y: number, r: Rects): Target | null => {
  const d = v.dock;
  const dock = r.dock;
  if (d === undefined || dock.h <= 0) return null;
  if (d.held === true) return heldBar(v, x, y, dock);
  if (y === dock.y) {
    const at = titleSpan(dockPane(d, dock), dock);
    return x >= dock.x + at.from && x < dock.x + at.from + at.w ? { kind: 'dockTitle' } : { kind: 'dockEdge', handle: false };
  }
  // The rows the menu and the toasts take above the composer are not the conversation's (`dock-above.ts`): the
  // pane is asked with them taken off, so a press there is never read as a row of the reply they cover.
  return onBar(v, x, y, dock) ?? onComposer(v, x, y, dock) ?? onRow(dockPane(d, dock, aboveOf(v)), dock, x, y) ?? { kind: 'pane', id: DOCK_ID };
};

/** Held: the dock is the bar alone, with no title or edge to grab (`cockpit-dock.ts DOCK_HELD`) — a word of it, or the
 *  dock; and the line risen over the pane for a card (`Dock.line`), where a press places the caret as on any composer. */
const heldBar = (v: View, x: number, y: number, dock: Rect): Target => onBar(v, x, y, dock) ?? (v.dock?.line === true ? onComposer(v, x, y, dock) : null) ?? { kind: 'pane', id: DOCK_ID };

/** The rows the draft is drawn on, inside the dock's composer (M1 (a)). The rectangle and the row are the ones
 *  `drawComposer` used — its air above, its bar below — so a press lands on the line the frame drew there. A
 *  press below the last drawn row is still the composer's: it means the end of the draft, which is where a
 *  terminal has always put the caret when you click past the text. */
const onComposer = (v: View, x: number, y: number, dock: Rect): Target | null => {
  const spot = composerSpot(v, x, y, dock);
  return spot?.inside === true ? spot.at : null;
};

/** The same reading, **clamped into the draft's rows and told whether it was inside them** — what a drag that
 *  has wandered off the composer reads (1.38). A press captures the pointer, exactly as the sidebar's edge and
 *  the dock's border already do, so a drag that crosses the sidebar goes on selecting text instead of picking a
 *  repo up on its way past; and past the top row it clamps to the first row drawn, whose own index then pulls
 *  the window with it, because the window follows the caret (1.37). That is the whole of the auto-scroll: a
 *  drag above a scrolled draft keeps reaching earlier text with no timer and no second scrolling idea.
 *
 *  One arithmetic, two answers: `onComposer` is this with the bounds test kept, so a bare press outside the
 *  rows still belongs to whatever is drawn there (R7). */
export const composerSpot = (v: View, x: number, y: number, dock: Rect): { readonly at: ComposerAt; readonly inside: boolean } | null => {
  const d = v.dock;
  if (d === undefined) return null;
  const box = composerRect(d, dock);
  if (box.h <= 0) return null;
  // The rows the frame typed into, read through the composer's own shape and fold (R7, E35).
  const { draft } = composerShape(d.strip, box, composerFit(d, dock));
  const rows = draft.h;
  if (rows <= 0) return null;
  const row = y - draft.y;
  const column = x - draft.x;
  const held = Math.min(rows - 1, Math.max(0, row));
  const width = draft.w;
  // Off the top is the start of the first row drawn, off the bottom the end of the last: a drag upwards reaches
  // earlier text and downwards later, which is the only reading of "past the edge" that keeps its direction.
  // `width` is one column past every cell the row has, and the index walk stops at the row's end.
  return { at: { kind: 'composer', row: held, column: row === held ? column : (row < held ? 0 : width), rows, width }, inside: row === held };
};

/** A press in the composer, as the hit test reports it. */
type ComposerAt = Extract<Target, { kind: 'composer' }>;

/** A word of the status line, which is the **dock's** own last row now (P6). The spans are the ones the frame
 *  computed while drawing the row — read back off the view model rather than measured a second time here,
 *  because a bar that drops its status on a narrow dock would put every later word somewhere a second
 *  arithmetic would not expect (E35's rule). */
const onBar = (v: View, x: number, y: number, dock: Rect): Target | null => {
  const d = v.dock;
  const bar = d?.strip.bar;
  if (d === undefined || bar === undefined) return null;
  const at = composerRect(d, dock);
  if (at.h <= 0) return null;
  const shape = composerShape(d.strip, at, composerFit(d, dock));
  if (y !== shape.bar) return null;
  const span = bar.spans.find((s) => x - shape.draft.x >= s.from && x - shape.draft.x < s.to);
  return span === undefined ? null : { kind: 'bar', item: span.item };
};

/** The surface under the pointer once the sidebar and the tab bar have had their say: the dock at the foot of
 *  the work area, the panes above it, and the diff beside both. */
const inSurface = (v: View, x: number, y: number, r: Rects): Target | null => {
  if (r.dock.h > 0 && y >= r.dock.y && x < r.dock.x + r.dock.w) return inDock(v, x, y, r);
  // The diff's rectangle is the pane's, or the one-column rail a folded pane leaves — and no size at all where
  // there is neither, so nothing here is ever answered for a column the work area owns.
  return r.diff.w > 0 && x >= r.diff.x ? inDiff(v, x, y, r.diff) : inWork(v, x, y, r.work);
};

/** What is under the pointer in the diff's rectangle: its `»`, then a row of the change, then the pane — or, folded
 *  to its rail (T15), the `«` on the rail's last row and nothing else: the rest of the column is nobody's. */
const inDiff = (v: View, x: number, y: number, diff: Rect): Target | null => {
  // The board stands in the diff's rectangle on the Briefy tab: the same edge, the same fold, its own rows.
  const pane = besidePane(v, diff);
  if (pane === null) return v.geometry?.rail === true ? onFold(diff, x, y, { folded: true }) : null;
  const tab = onBoardTab(pane, diff, x, y);
  if (tab !== null) return tab;
  // The pane's left border is the edge a drag moves (T20): its rule is named, and only its grip answers a press.
  if (x === diff.x) return onFold(diff, x, y, { folded: false }) ?? { kind: 'diffEdge', handle: false };
  return onFold(diff, x, y, { folded: false }) ?? onRow(pane, diff, x, y) ?? { kind: 'pane', id: pane.id };
};

const onBoardTab = (pane: Pane, rect: Rect, x: number, y: number): Target | null => {
  // The label and its underline are one control, including the air under inactive labels.
  const inTitle = y === rect.y || y === rect.y + 1 && rect.h > BORDER + BORDER && typeof pane.title === 'object' && pane.title.under !== undefined;
  const name = inTitle ? titleTabAt(pane, rect, x) : null;
  const tab = BOARD_TABS.find((tab) => tab === name);
  return tab === undefined ? null : { kind: 'boardTab', tab };
};

/** The fold control's own cell, read off the arithmetic that drew it (`foldGlyphAt`, R7) — one cell, not the
 *  row: a click anywhere along the pane's bottom border folding it is the mistake the sidebar's `«` was. */
const onFold = (diff: Rect, x: number, y: number, o: { readonly folded: boolean }): Target | null => {
  const at = foldGlyphAt(diff, o);
  return x === at.x && y === at.y ? { kind: o.folded ? 'diffUnfold' : 'diffFold' } : null;
};

const DIFF = 'diff';

/** A cell of a pane's own content, as the line drawn there and the column in it (T18 row 7): where a text
 *  selection starts and where it reaches. The conversation, worker panes and diff, through the very window each drew its lines
 *  through (`contentIndexAt`, R7); null on controls and underneath overlays. */
export type Spot = { readonly pane: string; readonly index: number; readonly column: number };
export const spotAt = (v: View, x: number, y: number, size: { readonly cols: number; readonly rows: number }): Spot | null => {
  const r = layout(size.cols, size.rows, { ...v.geometry, diff: besideOpen(v) });
  if (selectionBlocked(v)) return null;
  const dock = dockSpot(v, r, x, y);
  if (dock !== undefined) return dock;
  if (v.diff !== undefined && r.diff.w > 0 && x >= r.diff.x) return spotIn({ id: DIFF, pane: diffPane(v.diff, r.diff), rect: r.diff }, x, y);
  const hit = paneRects(v.tree, r.work).find((p) => x >= p.rect.x && x < p.rect.x + p.rect.w && y >= p.rect.y && y < p.rect.y + p.rect.h);
  const pane = hit === undefined ? undefined : v.panes.find((p) => p.id === hit.id);
  return hit === undefined || pane === undefined ? null : spotIn({ id: hit.id, pane, rect: hit.rect }, x, y);
};

const selectionBlocked = (v: View): boolean => Boolean(v.modals?.length) || v.menu !== undefined || v.boardMenu !== undefined;

const dockSpot = (v: View, r: Rects, x: number, y: number): Spot | null | undefined => {
  if (r.dock.h <= 0 || y < r.dock.y || x >= r.dock.x + r.dock.w) return undefined;
  if (v.dock === undefined || v.dock.held === true) return null;
  return spotIn({ id: DOCK_ID, pane: dockPane(v.dock, r.dock, aboveOf(v)), rect: r.dock }, x, y);
};

const spotIn = (o: { readonly id: string; readonly pane: Pane; readonly rect: Rect }, x: number, y: number): Spot | null => {
  const at = contentIndexAt(o.pane, o.rect, x, y);
  return at === null ? null : { pane: o.id, ...at };
};

/** The scrolling region a target lies in — what the wheel moves. The wheel is the pointer's and it moves the
 *  **region** under it, never the thing under it (§3): a row of a pane's own content is that pane, and the line
 *  you type on, the status line, the dock's title and its edge are all the dock. The wheel used to be answered
 *  only by a bare `pane` target, so a report over a call row with a result under it, over a hunk's head or over
 *  the composer was consumed and moved nothing — and a call row with a result is most rows of a real worker's
 *  timeline, which is what "sometimes nothing" was (row 18, 2026-09-16). Null is what has no region: a hairline
 *  between two panes, a dialog, the menu, the furniture the wheel was never for. */
export const regionOf = (t: Target | null): string | null => {
  if (t === null) return null;
  if (t.kind === 'pane') return t.id;
  if (t.kind === 'paneRow' || t.kind === 'paneHere' || t.kind === 'paneClose') return t.pane;
  // The `»` and the left edge are cells of the diff pane's own border: the wheel over them moves the diff, as
  // over the rest of the box.
  if (t.kind === 'diffFold' || t.kind === 'diffEdge') return DIFF;
  return DOCK_PARTS.has(t.kind) ? DOCK_ID : null;
};
const DOCK_PARTS: ReadonlySet<Target['kind']> = new Set(['composer', 'bar', 'dockTitle', 'dockEdge']);

export const targetAt = (v: View, x: number, y: number, size: { readonly cols: number; readonly rows: number }): Target | null => {
  if (v.menu !== undefined || v.boardMenu !== undefined) return inMenu(v, x, y, size);
  // A dialog is modal to the pointer exactly as it is to the keyboard (M1). Asked before the sidebar, the tabs
  // and the panes, so a press *through* a card cannot reach the row it is covering — which is the same rule the
  // row menu above has always had, for the same reason.
  const modal = modalHit(v, size, x, y);
  if (modal !== null) return { kind: 'modal', at: modal };
  const r = layout(size.cols, size.rows, { ...v.geometry, diff: besideOpen(v) });
  // A grip is asked before the region it sits on (T20): it is the one part of an edge that answers a press, and
  // its cells are the ones the frame drew (`gripsOf`, R7).
  const grip = gripAt(gripsOf(v, r), x, y);
  if (grip !== null) return handleOf(grip, v, r);
  if (r.sidebar.w > 0 && x < r.sidebar.w) return inSidebar(v, x, y, { width: r.sidebar.w, height: size.rows });
  if (r.tabbar.h > 0 && y < r.tabbar.h) return inTabs(v, x, r.tabbar);
  return inSurface(v, x, y, r);
};

/** A press on a grip, as the edge's own target with `handle` set: the split's carries the rectangle it divides,
 *  read off the same `splitEdges` walk that placed the grip. */
const handleOf = (e: Edge, v: View, r: Rects): Target => {
  if (e.kind === 'rail') return { kind: 'sidebarEdge', handle: true };
  if (e.kind === 'dock') return { kind: 'dockEdge', handle: true };
  if (e.kind === 'diff') return { kind: 'diffEdge', handle: true };
  const split = splitEdges(v.tree, r.work).find((s) => s.dir === e.dir && s.path.join('') === e.path.join(''));
  return { kind: 'splitBorder', dir: e.dir, path: e.path, rect: split?.rect ?? r.work, handle: true };
};

/** Where the fold control's glyph actually is on the last row (§4.13). Expanded, `«` sits one column in from
 *  the sidebar's own edge — column 24 of a 26-column sidebar; folded, `»` is centred in the four columns. Both
 *  are read off the same arithmetic `cockpit-sidebar.ts` draws them with, so the hit is the glyph and not a
 *  whole row: a click anywhere along the bottom of the sidebar folding it is a click nobody meant. */
export const collapseColumn = (o: { readonly width: number; readonly collapsed: boolean }): number =>
  o.collapsed ? Math.floor((o.width - EDGE - 1) / SIDES) : Math.max(0, o.width - EDGE - 1);

/** An entry of one half, or nothing. The first entry of a half sits under its header **and** the blank row
 *  beneath it — both halves, the same way. The workers half was counted from one row higher, so every click
 *  there answered with the entry above the one under the pointer (found by asserting the halves against each
 *  other, §4.13). */
const halfAt = (v: View, y: number, height: number): Target | null => {
  const [repos, workers] = headerRowsAt(height);
  const [reposRows, workersRows] = halfRowsAt(height, v.sidebar.foot);
  // **Where the half is scrolled**, added back: `entryAt` counts the entry under the pointer within what was
  // drawn, and a half that has been wheeled down is drawing entry *n* at its top row.
  if (workers !== undefined && y >= workers) {
    // By the crew's own entries (R7): the fold and a filter's empty line take a place in the half as a worker does.
    const at = inHalf(y, workers + HEADER_AND_GAP, { count: crewEntries(v.sidebar).length, shown: workersRows, from: v.sidebar.workersFrom ?? 0, half: WORKERS_HALF });
    return at === null ? null : crewTarget(crewEntryAt(v.sidebar, at));
  }
  const at = inHalf(y, (repos ?? 0) + HEADER_AND_GAP, { count: v.sidebar.repos.length, shown: reposRows, from: v.sidebar.reposFrom ?? 0, half: REPOS_HALF });
  return at === null ? null : { kind: 'repo', index: at };
};

/** What an entry of the crew answers a press with: its worker, the fold, or nothing for a filter's empty line. */
const crewTarget = (e: CrewEntry | null): Target | null => (e?.kind === 'worker' ? { kind: 'worker', index: e.index } : e?.kind === 'fold' ? { kind: 'settledFold' } : null);

/** Which entry of a half a row is on, counting from the row that half is scrolled to. The bound is what is
 *  **visible**: the rows the half draws entries in, nothing under them — the header's blank row never scrolls, so it
 *  is no one's, and nor is the blank under a whole-entry half's last entry. */
const inHalf = (y: number, from: number, half: { readonly count: number; readonly shown: number; readonly from: number; readonly half: Half }): number | null =>
  y < from || y >= from + windowRowsOf(half.half, half.shown) ? null : entryAt(y + firstRowOf(half), from, half);

/** `+ new` at the right end of the repos header, in the columns the sidebar draws it in (R7) — the last before
 *  the edge. Nothing at all in a folded sidebar: four columns hold no word. */
const onNew = (v: View, x: number, y: number, width: number): boolean => v.geometry?.collapsed !== true && y === (headerRowsAt(0)[0] ?? 0) && x >= width - 1 - NEW_WORD.length && x < width - 1;

/** The foot's two chips (task row 70), read off the columns `sidebar-foot.ts` drew them in — only where it drew them. */
const onFoot = (v: View, x: number, y: number, o: { readonly width: number; readonly height: number }): Target | null => {
  const at = y === o.height - 1 && v.sidebar.foot !== undefined ? footAt(x, o.width) : null;
  if (at === null) return null;
  return at === GEAR_HIT ? { kind: 'gear' } : { kind: 'exit' };
};

/** A count on the workers header, in the columns `countSpans` drew it in (R7) — none on a folded sidebar, which
 *  has no header. */
const onCount = (v: View, x: number, y: number, o: { readonly width: number; readonly height: number }): Target | null => {
  if (v.geometry?.collapsed === true || y !== headerRowsAt(o.height)[1]) return null;
  const span = countSpans(o.width - EDGE, countsOf(v.sidebar), v.sidebar.filter ?? null).find((s) => x >= s.from && x < s.from + s.w);
  return span === undefined ? null : { kind: 'crewCount', count: span.filter };
};

const inSidebar = (v: View, x: number, y: number, o: { readonly width: number; readonly height: number }): Target | null => {
  const divider = (headerRowsAt(o.height)[1] ?? 0) - 1;
  if (y === o.height - 1 && x === collapseColumn({ width: o.width, collapsed: v.geometry?.collapsed === true })) return { kind: 'collapse' };
  const foot = onFoot(v, x, y, o);
  if (foot !== null) return foot;
  if (x === o.width - 1) return { kind: 'sidebarEdge', handle: false };
  if (y === divider) return { kind: 'divider' };
  return onNew(v, x, y, o.width) ? { kind: 'newRepo' } : (onCount(v, x, y, o) ?? halfAt(v, y, o.height));
};

/** The sidebar's own last column, and the two halves centring divides between. */
const EDGE = 1;
const SIDES = 2;

/** Which chip a column is on, laid out **in the strip's own rectangle**. It used to ask for the layout at an
 *  unbounded width, which is a strip that never overflows, never grows its `<` and `>` buttons and never
 *  scrolls — so on any strip that did, every click answered with a chip several places to the left, and a click
 *  on `+` answered with a chip at all. */
const inTabs = (v: View, x: number, rect: Rect): Target | null => {
  const at = tabColumnsOf(v.tabs, rect).find((col) => x >= col.from && x < col.to);
  if (at === undefined) return null;
  if (at.id === GEAR_HIT) return { kind: 'gear' };
  if (at.id === EXIT_HIT) return { kind: 'exit' };
  if (at.id === SCROLL_LEFT_HIT || at.id === SCROLL_RIGHT_HIT) return { kind: 'stripScroll', to: stripScrollBy(v.tabs, rect, at.id === SCROLL_LEFT_HIT ? -1 : 1) };
  return at.id === AGENTS_HIT ? { kind: 'agents' } : { kind: 'tab', id: at.id };
};

/** A press while the menu is up: the item it is on, or the space around it. The rectangle is the one the frame
 *  drew (`menuRect`), so an item is a row *inside the box* — not "anywhere to the right of where it opened",
 *  which is what made a click in a pane fifty columns away run `stop it` on a worker. */
const inMenu = (v: View, x: number, y: number, size: { readonly cols: number; readonly rows: number }): Target => {
  if (v.boardMenu !== undefined) {
    const pane = paneInner(layout(size.cols, size.rows, { ...v.geometry, diff: besideOpen(v) }).diff, { bleed: true });
    return inSheet(v.boardMenu, pane, x, y);
  }
  const m = v.menu;
  if (m === undefined) return { kind: 'menuAway' };
  const rect = menuRect(m, size);
  const inside = x > rect.x && x < rect.x + rect.w - BORDER && y > rect.y && y < rect.y + rect.h - BORDER;
  return inside ? { kind: 'menuItem', item: y - rect.y - BORDER } : { kind: 'menuAway' };
};
const inSheet = (menu: NonNullable<View['boardMenu']>, pane: Rect, x: number, y: number): Target => {
  const { rect, picks } = rowMenuLayout(pane, menu.sheet);
  if (x < rect.x || x >= rect.x + rect.w || y < rect.y || y >= rect.y + rect.h) return { kind: 'menuAway' };
  const item = picks[y - rect.y];
  return item === null || item === undefined ? { kind: 'menuBlank' } : { kind: 'menuItem', item };
};

/** A box costs a column and a row on each side. */
const BORDER = 1;
