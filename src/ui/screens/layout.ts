// The cockpit's geometry (the herdr brief, step "layout"): terminal size and a little state in, six rectangles
// out, and nothing drawn. It is separate from `floor.ts` on purpose — the floor solves for *widths* it hands to
// `beside`, which is the right shape for three regions over a dock, and wrong for a surface that splits into a
// work area and a diff. The floor keeps its own numbers until the cockpit replaces it.
//
// Every number here was read out of herdr's own `client/shell/config.rs::layout` rather than the brief's prose,
// and where the two disagreed the source won (the owner, 2026-09-07). The one that differs: the brief says
// mobile begins at 60 columns; `config.rs` reads `DEFAULT_MOBILE_WIDTH_THRESHOLD`, which is **64** — the same
// sixty-four `floor.ts` already cites as herdr's threshold.
//
// A region that is not on screen is a rectangle of no size, never null: a caller that has to ask whether the
// diff exists before it can measure it is a caller that will one day forget to.

/** Half-open, in cells: `x` and `y` are the first column and row, `w` and `h` how many follow. */

/** A drag handle's cells (`grips.ts`): three — enough to aim at, and short enough to stay a handle rather than a second
 *  rule. Geometry, so the dock can keep its edge's words clear of it without reaching for the grips' drawing. */
export const GRIP_CELLS = 3;
/** Two halves: the room either side of the grip. */
const HALVES = 2;
/** Where a grip starts along an edge `length` cells long, from the edge's own first cell: its middle three. */
export const gripOffset = (length: number): number => Math.floor((length - GRIP_CELLS) / HALVES);

export type Rect = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

/** The six the cockpit composes every frame from. `header` is drawn only in the mobile shape, where `sidebar`
 *  and `tabbar` are empty; above the threshold it is the empty one.
 *
 *  `work` is the **panes'** rectangle and `dock` the supervisor's, under them (P6). The dock is docked to the
 *  foot of the work area on every tab, and the diff keeps its full height beside both: a change is a document
 *  and the conversation is not about it. */
export type Rects = {
  readonly header: Rect;
  readonly sidebar: Rect;
  readonly tabbar: Rect;
  readonly work: Rect;
  readonly dock: Rect;
  readonly diff: Rect;
};

/** What the frame needs to know beyond its size. Every field is optional and defaults to herdr's own default,
 *  so a caller states only what it has changed. */
export type Cockpit = {
  /** The sidebar is folded to its compact width rather than hidden: herdr's `SidebarCollapsedMode::Compact`. */
  readonly collapsed?: boolean;
  /** What the owner dragged the sidebar to, before the clamp. */
  readonly sidebarWidth?: number;
  readonly tabs?: number;
  readonly hideTabBarWhenSingleTab?: boolean;
  /** Whether there is a diff to show. With none the work area takes the whole surface. */
  readonly diff?: boolean;
  /** What the owner dragged the diff pane to, in columns (T20). Absent, the pane takes its share of the surface
   *  (`WORK_SHARE`), which is what every recorded state and every terminal size opens at. Clamped like the
   *  sidebar's width: never under `DIFF_MIN`, and the work area keeps `WORK_MIN` columns however far it is
   *  dragged. */
  readonly diffWidth?: number;
  /** The diff folded to its rail (T15): one column at the surface's right edge, `«` on its last row, the
   *  folded sidebar's twin turned round. The work area gives that column up. Read only when `diff` is off — an
   *  open pane has its own `»` and needs no rail. */
  readonly rail?: boolean;
  /** How many rows the docked supervisor takes off the foot of the work area (P6); absent or zero is a frame
   *  with no dock, which is what every recorded state is. It is a **row count**, not a flag, because one number
   *  has to answer the panes' height, the worker's `stty`, the hit test and the drag (R7). */
  readonly dock?: number;
  /** The rows a folded dock's draft lifts its box **over** the panes (the owner, 2026-09-25): a worker tab keeps
   *  the dock folded to one line so the worker has the height, and a draft of four lines showed only its last.
   *  The panes keep their rectangle — and the worker its `stty`, which never reads this — so typing never
   *  resizes a program; only the dock is drawn taller, up the rows it covers. Absent or zero: none. */
  readonly rise?: number; /** The rows of the panes a risen dock leaves; absent, `RISE_KEEP`. */ readonly keep?: number;
};

/** herdr's `DEFAULT_MOBILE_WIDTH_THRESHOLD` (`src/config.rs:78`), and the width at or under which the sidebar
 *  and the tab bar give way to two header rows. */
export const MOBILE_MAX = 64;
/** The mobile header, and what it shrinks to on a terminal shorter than itself. */
const HEADER_ROWS = 2;
/** Compact, not hidden: the sidebar keeps four columns so the state dots stay readable. */
const COLLAPSED_WIDTH = 4;
export const MIN_WIDTH = 18;
export const MAX_WIDTH = 36;
export const DEFAULT_WIDTH = 26;
/** One row, when there is a tab bar at all. */
const TAB_ROWS = 1;
/** The work area's share of the surface when a diff is open; the diff takes the remainder, so the two always
 *  add back to the surface exactly and no column is lost to rounding. */
const WORK_SHARE = 0.62;
/** The fewest columns a dragged diff pane keeps — its title, a file's counts and a line of change — and the
 *  fewest the work area keeps beside it, so a drag can never hide the pane a worker is in (T20). */
export const DIFF_MIN = 20;
export const WORK_MIN = 30;
/** Folded, the diff keeps one column — its rail — as the folded sidebar keeps four. */
export const RAIL_WIDTH = 1;

const EMPTY: Rect = { x: 0, y: 0, w: 0, h: 0 };

/** Never negative: Rust's `saturating_sub`, which every one of herdr's own numbers is written in terms of. */
const cut = (n: number, by: number): number => Math.max(0, n - by);

/** Held between two bounds, the high one winning where they cross: a region asked for more than there is gets
 *  what there is. Exported because the dock's own height is clamped the same way and against the same
 *  rectangles (R7) — two clamps are two answers waiting to disagree. */
export const clamp = (n: number, low: number, high: number): number => Math.min(high, Math.max(low, n));

/** How wide the sidebar actually is: collapsed to its compact width or the owner's within the bounds, then held
 *  under the terminal so a narrow window keeps at least one column for everything else. */
const sidebarWidthOf = (cols: number, s: Cockpit): number => {
  const asked = s.collapsed === true ? COLLAPSED_WIDTH : clamp(Math.round(s.sidebarWidth ?? DEFAULT_WIDTH), MIN_WIDTH, MAX_WIDTH);
  return Math.min(asked, cut(cols, 1));
};

/** How wide an open diff pane is: the owner's columns held between the pane's own floor and what the work area
 *  must keep — the high bound winning on a surface too narrow for both — or its share of the surface where
 *  nothing was ever dragged. One clamp, read by the drag and by `^A ←→` alike (R7, T20). */
export const diffWidthOf = (mainW: number, s: Pick<Cockpit, 'diffWidth'>): number =>
  s.diffWidth === undefined ? cut(mainW, Math.floor(mainW * WORK_SHARE)) : clamp(Math.round(s.diffWidth), Math.min(DIFF_MIN, mainW), Math.max(0, mainW - WORK_MIN));

/** The tab bar is one row, or none: a terminal with a single row spends it on the surface, and a single tab can
 *  hide the bar when the owner asks — herdr's default leaves it showing. */
const tabRowsOf = (rows: number, s: Cockpit): number =>
  rows > 1 && !(s.hideTabBarWhenSingleTab === true && (s.tabs ?? 1) === 1) ? TAB_ROWS : 0;

/** Under the threshold the sidebar and the tab bar are gone and two rows say where you are, because a sidebar
 *  that has eaten half a narrow terminal is not a sidebar. */
const mobile = (cols: number, rows: number, s: Cockpit): Rects => {
  const h = Math.min(rows, HEADER_ROWS);
  const [work, dock] = docked({ x: 0, y: h, w: cols, h: cut(rows, h) }, s);
  return { header: { x: 0, y: 0, w: cols, h }, sidebar: EMPTY, tabbar: EMPTY, work, dock, diff: EMPTY };
};

/** The work area split in two: the panes above, the dock at its foot. The dock never takes the whole area from
 *  the panes unless it was asked to — zoomed, `dock` is the area itself — and a work area shorter than the dock
 *  gives it what there is, because a composer you cannot see is a client you cannot type into. */
const docked = (work: Rect, s: Cockpit): readonly [Rect, Rect] => {
  const h = Math.min(work.h, Math.max(0, Math.round(s.dock ?? 0)));
  const panes = { ...work, h: cut(work.h, h) };
  const rise = Math.min(Math.max(0, Math.round(s.rise ?? 0)), cut(panes.h, s.keep ?? RISE_KEEP));
  return [panes, { ...work, y: panes.y + panes.h - rise, h: h + rise }];
};

/** The rows of the panes a risen dock never covers: a bordered pane's title and one row under it — nor the `/`
 *  menu risen over them (`cockpit-live.ts widthsOf`, task row 62). */
export const RISE_KEEP = 2;

/** Whether the region beside the work area is open, off a drawn view: the diff on a worker tab, the board on the
 *  Briefy tab (2026-09-24). One reading, for the frame, the hit test and the dialogs' own layout (R7). */
export const besideOpen = (v: { readonly diff?: unknown; readonly board?: unknown }): boolean => v.diff !== undefined || v.board !== undefined;

export const layout = (cols: number, rows: number, s: Cockpit = {}): Rects => {
  if (cols <= MOBILE_MAX) return mobile(cols, rows, s);
  const sidebar = sidebarWidthOf(cols, s);
  const mainX = sidebar;
  const mainW = cut(cols, sidebar);
  const tabH = tabRowsOf(rows, s);
  const surfaceH = cut(rows, tabH);
  // The diff rectangle is the rail when the pane is folded: the same rectangle, one column wide, so every
  // reader that measures the diff by its rectangle measures the rail the same way (R7).
  const workW = s.diff === true ? cut(mainW, diffWidthOf(mainW, s)) : cut(mainW, s.rail === true ? RAIL_WIDTH : 0);
  const [work, dock] = docked({ x: mainX, y: tabH, w: workW, h: surfaceH }, s);
  return {
    header: EMPTY,
    sidebar: { x: 0, y: 0, w: sidebar, h: rows },
    tabbar: { x: mainX, y: 0, w: mainW, h: tabH },
    work,
    dock,
    diff: { x: mainX + workW, y: tabH, w: cut(mainW, workW), h: surfaceH },
  };
};
