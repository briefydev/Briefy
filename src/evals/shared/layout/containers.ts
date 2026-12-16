// E76 — where the containers are. A container is any region with its own ground or border (the design system,
// §1), and this file answers *where* each one is on a drawn frame. Two sources, and no third:
//
//  · the regions the cockpit already solves for — `layout()` for the sidebar and the tab strip, `paneRects()`
//    for the panes. Read, never re-derived: a gate that computed the geometry its own way would be measuring
//    its own arithmetic rather than the screen (R7).
//  · the boxes the frame actually draws — a modal, a toast, a menu, a card. Their rectangles are solved inside
//    `cockpit.ts` and exported by nothing, so they are found in the grid by their own corners instead. That is
//    not a second arithmetic: it is reading the picture.
//
// `content` is the region whose cells are text. Everything between `rect` and `content` is the container's own
// air, and B1 is the assertion that it stays air.
import { layout, type Rect } from '../../../ui/screens/layout.js';
import { paneRects } from '../../../ui/screens/cockpit-panes.js';
import { headerRowsAt } from '../../../ui/screens/cockpit-sidebar.js';
import type { View } from '../../../ui/screens/cockpit.js';
import { boxesOf, sameRect, type Grid } from '../screens/capture.js';

export type Container = {
  readonly name: string;
  /** The whole region, border and all. */
  readonly rect: Rect;
  /** The region a ground may fill. herdr insets an entry's *ink* by a column and lets its *block* bleed to the
   *  container's own edge (`cockpit-sidebar.ts`, and the captures E44 gates it against), so C6's "from the inset
   *  column" is about the ink and this is what a lift is measured against. */
  readonly block: Rect;
  /** The region whose cells are text. */
  readonly content: Rect;
  readonly bordered: boolean;
  /** The interior belongs to a process, not to us: a worker's terminal draws its own margin (W2), so C3 and C4
   *  are not ours to assert inside it. The border and its column of air still are. */
  readonly opaque: boolean;
  /** Rows carrying a section header, absolute (C3, B2). */
  readonly headers: readonly number[];
  /** A list whose rows can be lifted (§1 C6). */
  readonly list: boolean;
  /** Its entries are two rows each (§2 L1), so B6 has something to pair. A collapsed sidebar's are one. */
  readonly paired: boolean;
  /** What is drawn over this container by something else. A row an overlay crosses was not drawn by the
   *  container underneath it, so it is not judged as if it were. */
  readonly covered: readonly Rect[];
  /** Rows inside the container that are not an entry and never pair with one — a header, the divider, the half's
   *  own footer, the collapse control. Absolute, and read out of `headerRowsAt` rather than counted again (R7). */
  readonly structural: readonly number[];
};

const BORDER = 1;
/** herdr's `Block::inner` plus the content margin: text starts at x+2 from a bordered edge (C2). */
const INSET = 1;
const SIDES = 2;
/** The sidebar's own last column is a rule and the drag handle, not content. */
const EDGE = 1;
/** The rule between the sidebar's two halves, and the repos half's own last row. */
const DIVIDER = 1;
const FOOTER = 1;
/** C3 and C4 are owed only by a container with room to spend two rows on air. */
export const TALL = 6;

const shrink = (rect: Rect, o: { readonly x: number; readonly y: number }): Rect => ({
  x: rect.x + o.x,
  y: rect.y + o.y,
  w: Math.max(0, rect.w - o.x * SIDES),
  h: Math.max(0, rect.h - o.y * SIDES),
});

const empty = (rect: Rect): boolean => rect.w <= 0 || rect.h <= 0;

/** Whether two rectangles share any cell at all. */
const crosses = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** `footer` is how many of the container's own last rows are not content — a pane's composer. It shrinks the
 *  content; C4 reads the footer back out of the picture instead (`rules.ts`), so nothing stores it. */
const bordered = (name: string, rect: Rect, o: { readonly opaque: boolean; readonly footer: number }): Container => ({
  name,
  rect,
  block: shrink(rect, { x: BORDER, y: BORDER }),
  content: shrink({ ...rect, h: rect.h - o.footer }, { x: BORDER + INSET, y: BORDER }),
  bordered: true,
  opaque: o.opaque,
  headers: [],
  list: false,
  paired: false,
  structural: [],
  covered: [],
});

/** The sidebar: its own ground, no border, a rule down its last column, and two headed lists in it. */
/** The sidebar. Collapsed it is four columns wide, and herdr spends none of them on air — its own capture puts
 *  the entry's number in the first column — so the inset is a thing the expanded shape has and this one does
 *  not, and its rows are single, not paired. */
const sidebarOf = (rect: Rect, o: { readonly collapsed: boolean }): Container => {
  const headers = o.collapsed ? [] : headerRowsAt(rect.h).map((y) => rect.y + y);
  const inset = o.collapsed ? 0 : INSET;
  // The workers header opens the second half, and the two rows above it are the divider and the repos half's
  // own footer — `headerRowsAt` counts both into its answer, so neither is counted again here.
  const divider = (headers[1] ?? rect.y) - DIVIDER;
  return {
    name: 'sidebar',
    rect,
    block: { x: rect.x, y: rect.y, w: Math.max(0, rect.w - EDGE), h: rect.h },
    content: { x: rect.x + inset, y: rect.y, w: Math.max(0, rect.w - inset - EDGE), h: rect.h },
    bordered: false,
    opaque: false,
    headers,
      list: true,
    paired: !o.collapsed,
    structural: o.collapsed ? [] : [...headers, divider, divider - FOOTER, rect.y + rect.h - 1],
    covered: [],
  };
};

const tabbarOf = (rect: Rect): Container => ({
  name: 'tabbar',
  rect,
  block: rect,
  content: shrink(rect, { x: INSET, y: 0 }),
  bordered: false,
  opaque: false,
  headers: [],
  list: false,
  paired: false,
  structural: [],
  covered: [],
});

/** What a box is, by where it is: a pane if the panes' own rectangles put one there, an overlay otherwise. A
 *  pane's interior is a process's business (W2); an overlay's is entirely ours.
 *
 *  **No footer any more** (§2, P6): the composer and the status line are inside the dock, under the pane tree,
 *  so no worker pane spends its own last rows on them and its every content row is content. */
const boxContainer = (rect: Rect, panes: readonly Rect[]): Container => {
  const pane = panes.some((p) => sameRect(p, rect));
  return bordered(pane ? 'pane' : 'overlay', rect, { opaque: pane, footer: 0 });
};

/** Every container on one drawn frame. */
export const containersOf = (v: View, grid: Grid, size: { readonly cols: number; readonly rows: number }): readonly Container[] => {
  const r = layout(size.cols, size.rows, { ...v.geometry, diff: v.diff !== undefined, tabs: v.tabs.tabs.length });
  // The tree's own rectangle, which `layout()` has already taken the dock's rows off the bottom of (P6).
  const panes = paneRects(v.tree, r.work).map((p) => p.rect);
  const chrome = [
    ...(empty(r.sidebar) ? [] : [sidebarOf(r.sidebar, { collapsed: v.geometry?.collapsed === true })]),
    ...(empty(r.tabbar) ? [] : [tabbarOf(r.tabbar)]),
  ];
  const boxes = boxesOf(grid).map((rect) => boxContainer(rect, panes));
  // An overlay is drawn *over* whatever was there; the rows it crosses stop being the region underneath.
  const overlays = boxes.filter((k) => k.name === 'overlay').map((k) => k.rect);
  const under = (k: Container): Container => ({ ...k, covered: overlays.filter((o) => o !== k.rect && crosses(o, k.rect)) });
  return [...chrome, ...boxes].map(under);
};
