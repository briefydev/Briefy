// The cockpit's tabs and panes, as state (the cockpit brief §3). Pure: a model and reducers over it, nothing
// drawn and nothing fetched. `cockpit-panes.ts` already knew how to *draw* a split tree and how to answer
// "which pane is left of this one"; what was missing was anywhere to keep one, so every suffix behind `^A`
// except `d` answered with a sentence saying it was not wired.
//
// The shape is herdr's (`src/layout.rs`): a tab holds a tree of panes, one pane has the keys, and a zoomed pane
// is the tree with one leaf drawn over all of it. Two things are ours, because the cockpit has them and herdr
// does not: a pane knows **what it is showing** — the supervisor transcript, or one worker's terminal — and it
// keeps its own scrollback position, so two panes on two workers do not share one.
import { DOCK_DEFAULT, DOCK_ID } from './screens/cockpit-dock.js'; import { leftOut } from '../core/left-out.js';
import { inDirection, paneRects, type Node } from './screens/cockpit-panes.js';
import { layout, type Rect } from './screens/layout.js';
import { clampBack, placeOf, type Room } from './screens/scroll.js';
import { BOARD_PANE, DIFF_PANE, boardLocalOf, boardLocalTo, scrollBoardTab, selectedSubject, taskRegion, type BoardTabState } from './board-tab-state.js';
export { BOARD_PANE, BOARD_TABS, DIFF_PANE, boardLocalOf, boardLocalTo, boardTabOf, panePlace, selectBoardTab, type BoardTab } from './board-tab-state.js';

/** What one pane is showing: a task's worker, or nothing yet when it is null. **Never the supervisor** (P6) —
 *  the conversation is the dock's, on every tab, and a tab holds workers. */
export type PaneAt = {
  readonly reading?: true;
  readonly subject: string | null;
  /** How far back from the live end, in rows. */
  readonly back: number;
  /** Rows that arrived **below the window while you were reading back through it** (T62 row 2): what the dock's
   *  `▼ n new` mark counts. Absent at the live end, where nothing can be unseen — the rows are on screen. Kept
   *  per region, because two panes scrolled back are two readers. */
  readonly unseen?: number;
  /** Columns the region's code is slid out past its left edge — the diff's alone (`diff-slide.ts`, 2026-09-25).
   *  Absent, or 0, nothing is slid. */
  readonly left?: number;
};

/** A pane at a distance from its live end. **The live end clears what was unseen**: the rows are on screen, so
 *  a mark counting them would be counting what you are looking at. One owner, because the page keys, the wheel,
 *  `^End`, `^L` and the anchor all write `back` (R7). */
const backTo = (p: PaneAt, back: number): PaneAt => (back <= 0 ? { subject: p.subject, back: 0, ...(p.reading === true ? { reading: true } : {}), ...(p.left === undefined ? {} : { left: p.left }) } : { ...p, back });

/** A region slid `left` columns. A region never slid keeps no field for it, so its shape is what it always was. */
const leftTo = (p: PaneAt, left: number): PaneAt => (left > 0 || p.left !== undefined ? { ...p, left: Math.max(0, left) } : p);

export type CockpitTab = BoardTabState & {
  readonly id: string;
  readonly tree: Node;
  readonly panes: Readonly<Record<string, PaneAt>>;
  readonly focused: string;
  /** The one pane drawn over the whole tab, or null. `^A z` toggles it. */
  readonly zoomed: string | null;
  /** What `+`'s dialog named it (§B10). Absent, the strip labels the tab by what its panes show, or by its ordinal where
   *  they show nothing or several things (`live-tabs.ts plainLabel`). */
  readonly label?: string;
  /** A tab opened for a task that has been filed and not yet answered for (§5). It is on the strip **now** —
   *  every orchestrator that files work puts the new thing in the list immediately — and `task.created` binds
   *  it to the id, or the daemon's refusal closes it again. */
  readonly pending?: boolean;
};

/** What the arrows and `h j k l` mean right now. `keys` is the ordinary cockpit; the other two are herdr's own
 *  modes, and both leave on Esc — a mode you cannot get out of is a trap, not a mode. */
type CockpitMode = 'keys' | 'copy' | 'resize';

export type Cockpit = {
  /** The worker tabs, in strip order. **None until something is put in one** (the owner, 2026-10-04), and with none
   *  `front` is true: every way off the Briefy tab has a tab to land on, and closing the last lands back on it. */
  readonly tabs: readonly CockpitTab[];
  readonly at: number;
  /** **The Briefy tab** (the owner, 2026-09-24): the first chip on the strip, and never closed. It is kept beside
   *  `tabs` rather than in it, so a worker tab's number, `^A 1..9` and the layout a restart opens on (`treeToKeep`)
   *  mean what they meant. It holds no worker: its work area is the conversation, whole, and the board stands
   *  beside it. Its regions — the dock and the board — keep their own keys and scroll, as a tab's panes do. */
  readonly briefy: CockpitTab;
  /** The Briefy tab has the screen. `tabOf` answers with it, so every reader of "the tab you are on" reads it. */
  readonly front: boolean;
  /** How far the tab strip was scrolled by hand — `<`, `>`, the wheel over it (2026-10-05) — and the tab in front then.
   *  It holds while that tab stays in front; any other tab coming to the front centres the strip on it again. */
  readonly strip?: { readonly scroll: number; readonly at: number; readonly front: boolean };
  /** The sidebar folded to its compact width (herdr's `SidebarCollapsedMode::Compact`). */
  readonly collapsed: boolean;
  readonly mode: CockpitMode;
  /** The dock folded to its composer line and the status line (P6). It is the **session's**, not a tab's: the
   *  dock is on every tab and one of them holding a different shape of it is a layout that changes under you. */
  readonly dockCollapsed: boolean;
  /** `^A z` with the keys in the dock: it takes the whole work area, so the conversation can be read. */
  readonly dockZoomed: boolean;
  /** Last time this project's board was left: its next visit names merges made while it was away. */
  readonly boardSeen?: number;
  /** Transient board modes belong to this project's cockpit, never its kept layout. */
  readonly boardView?: { readonly marked?: readonly string[]; readonly query?: string | undefined; readonly peek?: string | undefined; readonly details?: string | undefined; readonly folded?: Readonly<Partial<Record<import('./screens/board-types.js').BoardSection, boolean>>> };
};

/** The first pane of the first tab: empty, at the live end, until a worker is put in it. */
const FIRST_PANE = 'p1', FIRST_TAB = 't1';
/** The Briefy tab's id on the strip, and the one leaf its tree keeps. The leaf never shows a worker (`showIn`),
 *  so its tab's dock always fills the work area (`dockFills`). */
export const BRIEFY_TAB = 'briefy';
const BRIEFY_PANE = 'briefy';

/** **The keys open in the dock** (T62 row 1). They opened on the first work pane, which is where the supervisor's
 *  conversation lived before P6 docked it — and after P6 that pane holds nothing until a worker is put in it,
 *  while the composer you type into and the answer you read are both the dock's. So PgUp, PgDn and `^End`, which
 *  move *the region the keys are in* (`keys.ts`), moved an empty pane: on the developer drive of 2026-09-21 no
 *  key scrolled a twenty-line answer at all. Tab, a click and `^A h j k l` still move them to a pane, and moving
 *  them is the deliberate act it reads as. */
const OPENS_ON = DOCK_ID;

export const emptyCockpit: Cockpit = {
  tabs: [{ id: FIRST_TAB, tree: { pane: FIRST_PANE }, panes: { [FIRST_PANE]: { subject: null, back: 0 } }, focused: OPENS_ON, zoomed: null }],
  at: 0,
  briefy: { id: BRIEFY_TAB, tree: { pane: BRIEFY_PANE }, panes: {}, focused: OPENS_ON, zoomed: null },
  front: false,
  collapsed: false,
  mode: 'keys',
  dockCollapsed: false, dockZoomed: false,
};

/** What a client opens on: the Briefy tab — the conversation is where every session begins — and the worker tabs'
 *  chat folded to its strip (the owner, 2026-09-24: a worker tab is the worker, full height; the conversation is
 *  the Briefy tab's). **No worker tab** (the owner, 2026-10-04: "I havent initiated any worker yet i see tab 1"):
 *  the empty `1` it opened with was the tab the conversation lived in before the Briefy tab, kept so the numbers
 *  would not move. A tab opens when something is put in it — a filed task, a worker picked, a room, `^A c`. The
 *  model's own empty value keeps the first worker tab in front and the dock open, so a state built from it means
 *  what it always meant. */
export const openingCockpit: Cockpit = { ...emptyCockpit, tabs: [], front: true, dockCollapsed: true };

const isPane = (n: Node): n is { readonly pane: string } => 'pane' in n;

/** Every pane id in a tree, in the order the tree holds them. */
export const panesIn = (n: Node): readonly string[] => (isPane(n) ? [n.pane] : [...panesIn(n.a), ...panesIn(n.b)]);

/** A fresh id that no tab is using. Counting the panes would reuse an id the moment one was closed, and a
 *  reused id inherits the closed pane's scroll position and subject — which is exactly the kind of ghost that
 *  is impossible to reproduce on purpose. */
const freshId = (c: Cockpit, prefix: string): string => {
  const taken = new Set([...c.tabs.map((t) => t.id), ...c.tabs.flatMap((t) => panesIn(t.tree))]);
  for (let n = 1; ; n += 1) {
    const id = `${prefix}${String(n)}`;
    if (!taken.has(id)) return id;
  }
};

export const tabOf = (c: Cockpit): CockpitTab => (c.front ? c.briefy : (c.tabs[Math.min(c.at, c.tabs.length - 1)] ?? emptyCockpit.tabs[0] ?? { id: FIRST_TAB, tree: { pane: FIRST_PANE }, panes: {}, focused: OPENS_ON, zoomed: null }));

/** The tab this session is on, with one field changed — the Briefy tab when it has the screen. */
export const withTab = (c: Cockpit, f: (t: CockpitTab) => CockpitTab): Cockpit => {
  if (c.front) return { ...c, briefy: f(c.briefy) };
  const at = Math.min(c.at, c.tabs.length - 1);
  return { ...c, tabs: c.tabs.map((t, i) => (i === at ? f(t) : t)) };
};

/** The pane that has the keys, with one field changed. */
export const withFocusedPane = (c: Cockpit, f: (p: PaneAt) => PaneAt): Cockpit =>
  withTab(c, (t) => ({ ...t, panes: { ...t.panes, [t.focused]: f(t.panes[t.focused] ?? { subject: null, back: 0 }) } }));

const focusedPane = (c: Cockpit): PaneAt => tabOf(c).panes[tabOf(c).focused] ?? { subject: null, back: 0 };

/** The worker **in front of you**: what the region with the keys is showing — and the selected row where that
 *  region never holds a worker, which the dock the keys open in never does (P6, T62 row 1). One owner, because
 *  the bar's subject, `^A a`, `^A t` and what `/` calls "this worker" naming two different workers is the exact
 *  thing §3 forbids (R7). The bar read the pane alone and went blank the moment the keys were in the dock. */
export const workerInFront = (c: Cockpit, selected: string | null): string | null => focusedPane(c).subject ?? selected;

/** The worker a worker tab is on: its focused pane's, else its first pane's — a room's tab opens with the keys in the
 *  dock (`OPENS_ON`), so the pane is where it says which room it is. Null on the Briefy tab, which holds none. */
export const workerOfTab = (c: Cockpit): string | null => {
  if (c.front) return null;
  const tab = tabOf(c);
  return focusedPane(c).subject ?? tab.panes[panesIn(tab.tree)[0] ?? '']?.subject ?? null;
};

/** Whether the diff pane is on screen (§B8). It is **contextual**: with `front` selected there are two panes,
 *  and selecting a worker or a task opens a third by itself on that task's change. `^A d` pins it the other way
 *  — open when the selection would close it, closed when the selection would open it — and pressing it again
 *  gives the decision back to the selection. One owner, because the layout, the pointer, the keys and the frame
 *  all have to agree about whether that rectangle exists. */
export type DiffPin = 'auto' | 'on' | 'off';
/** On the Briefy tab the region beside the work area is the board, and the selection has nothing to open there:
 *  it stands open by itself where it `fits`, and the same pin folds it to its rail or holds it open. */
export const diffOpen = (pin: DiffPin, selected: string | null, front = false, fits = true): boolean => (pin === 'auto' ? (front ? fits : selected !== null) : pin === 'on');
/** What `^A d` — and a click on the diff's `»` or the rail's `«` — makes of the pin: **the pane takes the
 *  opposite of what is on screen**, handed back to the selection when the selection would draw it that way, and
 *  pinned when it would not. It used to go pinned → `auto` whatever the selection said, so with the pane pinned
 *  open and a worker selected the press left it open, and pinned closed on the front it stayed closed: a key
 *  that changed nothing on screen (§6), and a fold glyph that did not fold (T15). */
export const pinnedNext = (pin: DiffPin, selected: string | null, front = false, fits = true): DiffPin => {
  const want = !diffOpen(pin, selected, front, fits);
  return diffOpen('auto', selected, front, fits) === want ? 'auto' : want ? 'on' : 'off';
};

/** What `layout()` is told about the diff, from the one reading of the pin (R7): whether the pane is open, and
 *  — folded on a selected worker — whether its one-column rail stands at the surface's right edge with `«` on
 *  its last row, the folded sidebar's twin turned round (T15). No selection, no rail: there is nothing to unfold to. */
export const diffLayout = (pin: DiffPin, selected: string | null, front = false, fits = true): { readonly diff: boolean; readonly rail: boolean } => {
  const diff = diffOpen(pin, selected, front, fits);
  return { diff, rail: !diff && (front || selected !== null) };
};

/** The fewest columns the Briefy tab's conversation keeps beside the board, and the fewest the board is worth
 *  drawing in (2026-09-24). Under either the board waits folded on its rail — `«`, `^A d` — and the conversation,
 *  the one channel, keeps the whole width: a board squeezed to twenty columns reads `nothing runnin`. */
const FRONT_WORK_MIN = 60;
const BOARD_MIN = 34;
/** Rows do not decide a width; `layout` is asked for one row of them. */
const ANY_ROWS = 1;

type Sizing = { readonly cockpitAt: { readonly width: number; readonly diff: number | null }; readonly cockpit: Pick<Cockpit, 'collapsed' | 'front'>; readonly diffPin: DiffPin; readonly selected: string | null };

/** Whether the board and the conversation both have room at this width, laid out by `layout()` itself (R7) —
 *  the owner's dragged columns included, so a board dragged narrow is a board that fits. */
export const boardFits = (ui: Sizing, cols: number): boolean => {
  const r = layout(cols, ANY_ROWS, { sidebarWidth: ui.cockpitAt.width, collapsed: ui.cockpit.collapsed, diff: true, ...(ui.cockpitAt.diff === null ? {} : { diffWidth: ui.cockpitAt.diff }) });
  return r.work.w >= FRONT_WORK_MIN && r.diff.w >= BOARD_MIN;
};

/** What `layout()` is told from the client's own state, less the dock's rows (R7, T20): the sidebar's width and
 *  its fold, the diff's dragged columns where it has them, and whether the diff is open or folded to its rail.
 *  The frame, the hit test, the keys, the pointer and the worker's own `stty` all spread this one object, so no
 *  two of them can lay the surface out differently. */
export const sizedOf = (ui: Sizing, cols: number): { readonly sidebarWidth: number; readonly collapsed: boolean; readonly diffWidth?: number; readonly diff: boolean; readonly rail: boolean } => ({
  sidebarWidth: ui.cockpitAt.width,
  collapsed: ui.cockpit.collapsed,
  ...(ui.cockpitAt.diff === null ? {} : { diffWidth: ui.cockpitAt.diff }),
  ...diffLayout(ui.diffPin, ui.selected, ui.cockpit.front, ui.cockpit.front && boardFits(ui, cols)),
});

/** The tree as it is drawn: a zoomed pane is the whole tab. herdr keeps the split and draws one leaf over it,
 *  so unzooming restores the layout exactly rather than rebuilding it. */
export const drawnTree = (t: CockpitTab): Node => (t.zoomed === null ? t.tree : { pane: t.zoomed });

/** Whether the dock takes the whole work area: zoomed by `^A z`, or — at the size it opens at, never dragged and
 *  not folded — while **no pane on this tab has a worker to show**. An empty pane says only "no worker on this
 *  pane", and on the 2026-09-24 drive it held 35 of 50 rows while the conversation, the one channel, read an
 *  answer through six. The panes come back the moment a worker is put in one, which a task starting does on its
 *  own; a size somebody dragged the dock to is theirs, and is kept. */
export const dockFills = (c: Cockpit, want: number): boolean => {
  const tab = tabOf(c);
  return c.front || c.dockZoomed || (!c.dockCollapsed && want === DOCK_DEFAULT && panesIn(drawnTree(tab)).every((id) => (tab.panes[id]?.subject ?? null) === null && tab.panes[id]?.reading !== true));
};

/** Tab: the keys move to the next region on screen — each pane of the work area in turn, then the diff pane
 *  where there is one, then back to the first (§6). It is what makes the diff pane reachable without the mouse;
 *  the sidebar keeps its own keys (`^A b`, the pointer) rather than joining the cycle, because a sidebar that
 *  takes the arrows is a mode, and §6's Esc rule leaves no way out of one. */
export const nextRegion = (c: Cockpit, o: { readonly diff: boolean; /** The dock's size as dragged (`cockpitAt.dock`); absent, the one it opens at. */ readonly dock?: number }): string => {
  const tab = tabOf(c);
  const order = [...(dockFills(c, o.dock ?? DOCK_DEFAULT) ? [] : panesIn(drawnTree(tab))), DOCK_PANE, ...(o.diff ? [c.front ? BOARD_PANE : DIFF_PANE] : [])];
  const at = order.indexOf(tab.focused);
  return order[(at + 1) % Math.max(1, order.length)] ?? tab.focused;
};

/** The dock's own id, re-exported from the module that draws it so a reducer names it the way the frame does. */
export const DOCK_PANE = DOCK_ID;

/** A region that is not a leaf of the tab's tree: the diff beside the work area, and the dock under it. Both
 *  are focusable, both keep a scroll position of their own, and neither is ever given a worker to show. */
const NAMED: ReadonlySet<string> = new Set([DIFF_PANE, DOCK_PANE, BOARD_PANE]);

/** Half of the focused pane's rectangle, given to a new pane beside or under it. */
const HALF = 0.5;

const divided = (n: Node, pane: string, made: string, dir: 'beside' | 'under'): Node => {
  if (isPane(n)) return n.pane === pane ? { dir, at: HALF, a: n, b: { pane: made } } : n;
  return { ...n, a: divided(n.a, pane, made, dir), b: divided(n.b, pane, made, dir) };
};

/** The tree with one pane taken out; null when the pane *was* the tree. */
const without = (n: Node, pane: string): Node | null => {
  if (isPane(n)) return n.pane === pane ? null : n;
  const a = without(n.a, pane);
  const b = without(n.b, pane);
  if (a === null) return b;
  if (b === null) return a;
  return { ...n, a, b };
};

/** `^A v` and `^A -`: the focused pane gives half its rectangle to a new one, which opens on whatever the pane
 *  it came from was showing — splitting a worker's terminal to watch the same worker twice is not what anyone
 *  means by a split, but neither is landing on a blank pane with no way to say what it is for.
 *
 *  **A split divides a leaf of the tree**, and the keys open in a region that is not one (the dock, T62 row 1).
 *  Named a region the tree does not hold, `divided` found nothing to divide and the tab kept an entry and the
 *  keys for a pane it would never draw — the ghost `withPane` names. The tab's first pane gives the half
 *  instead, which is where `showIn` puts a worker for the same reason. */
export const split = (c: Cockpit, how: 'beside' | 'under'): Cockpit => {
  if (c.front) return c;
  const made = freshId(c, 'p');
  const tab = tabOf(c);
  const from = NAMED.has(tab.focused) ? (panesIn(drawnTree(tab))[0] ?? tab.focused) : tab.focused;
  const here = tab.panes[from] ?? { subject: null, back: 0 };
  return withTab(c, (t) => ({
    ...t,
    tree: divided(t.tree, from, made, how),
    panes: { ...t.panes, [made]: { subject: here.subject, back: 0 } },
    focused: made,
    // A split while zoomed would open a pane you cannot see. Unzoom, then split: the keys always end up
    // somewhere visible, which is the rule every one of these reducers keeps.
    zoomed: null,
  }));
};

/** `^A x`: the focused pane goes, its room falls to its sibling, and the keys land on whatever is left. A tab's
 *  last pane closes the tab, and the last tab's lands on the Briefy tab, which always has the conversation to draw
 *  (2026-10-04) — it was never closed, so an empty tab stayed on the strip for good. **A press on a pane's `✕`
 *  closes that pane** (`pane-close.ts`), whichever holds the keys, and they stay where they were. */
export const closePane = (c: Cockpit, id?: string): Cockpit => {
  const t = tabOf(c);
  const going = id ?? t.focused;
  if (c.front || (id !== undefined && !panesIn(t.tree).includes(id))) return c;
  const rest = without(t.tree, going);
  if (rest === null) return dropTab(c, c.at);
  const panes = Object.fromEntries(Object.entries(t.panes).filter(([pane]) => pane !== going));
  return withTab(c, () => ({ ...t, tree: rest, panes, focused: going === t.focused ? (panesIn(rest)[0] ?? t.focused) : t.focused, zoomed: null }));
};

export const zoom = (c: Cockpit): Cockpit => (c.front ? c : withTab(c, (t) => ({ ...t, zoomed: t.zoomed === null ? t.focused : null })));

/** `^A H J K L`: the focused pane and the one that way trade places. What moves is the **contents** — what each
 *  pane is showing and where it is scrolled — not the rectangles, so the layout you built stays the layout you
 *  built and the keys follow the thing you moved. */
export const swapDir = (c: Cockpit, dir: 'h' | 'j' | 'k' | 'l', rect: Rect): Cockpit => {
  if (c.front) return c;
  const t = tabOf(c);
  const to = inDirection(paneRects(drawnTree(t), rect), t.focused, dir);
  if (to === null) return c;
  const here = t.panes[t.focused];
  const there = t.panes[to];
  if (here === undefined || there === undefined) return c;
  return withTab(c, (was) => ({ ...was, panes: { ...was.panes, [was.focused]: there, [to]: here }, focused: to }));
};

/** `^A r` then a direction: the split holding the focused pane moves by one step of its own width. */
const STEP = 0.05;
/** A tenth of the span either way (T20): a pane can be dragged thin, never shut. */
const RATIO_MIN = 0.1;
const RATIO_MAX = 0.9;

/** A share held inside what a split can be: the same bounds for the chord and the drag (R7). */
const clampRatio = (at: number): number => Math.min(RATIO_MAX, Math.max(RATIO_MIN, at));

const resized = (n: Node, pane: string, by: number, want: 'beside' | 'under'): Node => {
  if (isPane(n)) return n;
  const holds = panesIn(n).includes(pane);
  const a = resized(n.a, pane, by, want);
  const b = resized(n.b, pane, by, want);
  if (!holds || n.dir !== want) return { ...n, a, b };
  // The nearest split of the right direction is the one that moves: a pane three levels down is still resized
  // by the edge you can see beside it, which is the only edge the chord could possibly mean.
  const deeper = [n.a, n.b].some((child) => !isPane(child) && child.dir === want && panesIn(child).includes(pane));
  if (deeper) return { ...n, a, b };
  return { ...n, a, b, at: clampRatio(n.at + by) };
};

/** The split at `path` from the tab's root, set to `ratio` — where the pointer is, as a share of the rectangle
 *  the split divides (`drags.ts`) — inside the bounds `^A r` keeps. The node is found again on every move, so a
 *  split that was closed mid-drag is simply not there and the drag moves nothing. */
const setAt = (n: Node, path: readonly ('a' | 'b')[], ratio: number): Node => {
  if (isPane(n)) return n;
  const [head, ...rest] = path;
  if (head === undefined) return { ...n, at: clampRatio(ratio) };
  return head === 'a' ? { ...n, a: setAt(n.a, rest, ratio) } : { ...n, b: setAt(n.b, rest, ratio) };
};

export const splitAt = (c: Cockpit, path: readonly ('a' | 'b')[], ratio: number): Cockpit => withTab(c, (t) => ({ ...t, tree: setAt(t.tree, path, ratio) }));

/** Every split of the tab you are on back to the half `^A v` and `^A -` open at (`^A =`, T20). */
export const splitsReset = (c: Cockpit): Cockpit => withTab(c, (t) => ({ ...t, tree: halved(t.tree) }));
const halved = (n: Node): Node => (isPane(n) ? n : { ...n, at: HALF, a: halved(n.a), b: halved(n.b) });

/** The tab whose splits are kept (T20): the first that is nobody's — no task's or room's `#N`, none still waiting
 *  on its number. That was the first tab, which every client opened with; tabs open on demand now (2026-10-04),
 *  and a task's tab split to watch that task is not the layout a restart should open on. */
const plainAt = (c: Cockpit): number => c.tabs.findIndex((t) => t.label === undefined);

/** That tab's tree — the layout a restart opens on — as the daemon keeps it (T20): null for a lone pane, which is
 *  the default and needs no keeping, and where there is no such tab. */
export const treeToKeep = (c: Cockpit): Node | null => {
  const tree = c.tabs[plainAt(c)]?.tree ?? null;
  return tree === null || isPane(tree) ? null : tree;
};

/** That tab given the tree the daemon kept for this folder (T20): its splits and shares back, every share inside
 *  the bounds a drag keeps, each pane opened empty — on the front, at the live end — because the worker a pane
 *  showed when the layout was last shaped is not a worker this session has. The keys stay where they are — the
 *  dock, or a pane the kept tree still holds — and land on the first pane only where the pane they were in is
 *  gone; nothing is zoomed. A client opens with no worker tab, so a layout you shaped opens its own tab, and the
 *  Briefy tab keeps the screen. A kept tree that is a lone pane, or none, leaves the tabs as they are. */
export const treeKept = (c: Cockpit, kept: Node | undefined): Cockpit => {
  if (kept === undefined || isPane(kept)) return c;
  const tree = bounded(kept);
  const first = panesIn(tree)[0] ?? FIRST_PANE;
  const opened = plainAt(c) < 0 ? { ...newTab(c), at: c.at, front: c.front } : c;
  const at = plainAt(opened);
  return { ...opened, tabs: opened.tabs.map((t, i) => (i === at ? { ...t, tree, panes: Object.fromEntries(panesIn(tree).map((id) => [id, t.panes[id] ?? { subject: null, back: 0 }])), focused: NAMED.has(t.focused) || panesIn(tree).includes(t.focused) ? t.focused : first, zoomed: null } : t)) };
};
const bounded = (n: Node): Node => (isPane(n) ? n : { ...n, at: clampRatio(n.at), a: bounded(n.a), b: bounded(n.b) });

/** One region put at a distance from its live end — the diff at a file's hunk head, a pane at a turn's own line
 *  — through the clamp and the live-end rule every other writer of `back` uses (R7, §8). */
export const shownBack = (c: Cockpit, pane: string, back: number, room: Room): Cockpit => withPane(c, pane, (p) => backTo(p, clampBack(back, room)));

export const resize = (c: Cockpit, dir: 'h' | 'j' | 'k' | 'l'): Cockpit => {
  if (c.front) return c;
  const want = dir === 'h' || dir === 'l' ? 'beside' : 'under';
  const by = dir === 'h' || dir === 'k' ? -STEP : STEP;
  return withTab(c, (t) => ({ ...t, tree: resized(t.tree, t.focused, by, want) }));
};

/** `^A c`: a new tab, one empty pane — and the keys in the dock, as they open (`OPENS_ON`): the new pane holds
 *  nothing until a worker is put in it, and the composer is the dock's on every tab (P6). */
export const newTab = (c: Cockpit, o: { readonly label?: string; readonly pending?: boolean; /** One no later tab takes, where an answer still comes for this one. */ readonly id?: string } = {}): Cockpit => {
  const tab = o.id ?? freshId(c, 't');
  const pane = freshId(c, 'p');
  // The new tab opens on **an empty transcript**: `subject: null` is the supervisor, and its own `back: 0` is
  // the live end (§B10). A label rides on the tab; without one the strip labels it by its ordinal, which is
  // what `^A 1..9` selects. A tab opened for a task it is still waiting on wears `#…` until it is bound (§5).
  const label = o.pending === true ? '#…' : o.label;
  return { ...c, tabs: [...c.tabs, { id: tab, tree: { pane }, panes: { [pane]: { subject: null, back: 0 } }, focused: OPENS_ON, zoomed: null, ...(label === undefined || label === '' ? {} : { label }), ...(o.pending === true ? { pending: true } : {}) }], at: c.tabs.length, front: false };
};

/** The tab a filed task was opened for, bound to the id the daemon answered with (§5): its label becomes `#57`,
 *  its pane shows that worker, and it stops being pending. `tab`: the one opened for that line, since two lines filed
 *  together may be answered in either order. */
export const bindPending = (c: Cockpit, tab: string, taskId: string): Cockpit => {
  const at = c.tabs.findIndex((t) => t.pending === true && t.id === tab);
  if (at < 0) return c;
  return {
    ...c,
    tabs: c.tabs.map((t, i) => {
      if (i !== at) return t;
      const { pending: was, ...rest } = t;
      leftOut(was);
      return { ...rest, label: `#${taskId}`, panes: Object.fromEntries(Object.entries(t.panes).map(([id, p]) => [id, { ...p, subject: taskId }])) };
    }),
  };
};

/** The daemon refused: the tab that was opened for it (`tab`) goes, and so does the promise it was making. With none
 *  named, every one waiting goes: nothing here will hear its answer. */
export const closePending = (c: Cockpit, tab?: string): Cockpit => {
  const at = c.tabs.findIndex((t) => t.pending === true && (tab === undefined || t.id === tab));
  return at < 0 ? c : tab === undefined ? closePending(dropTab(c, at)) : dropTab(c, at);
};

/** The strip without the tab at `at`. The tab you are on, by identity rather than by index: removing an **earlier**
 *  one shifts every index after it, so clamping alone moved you one tab to the right (R20 review). With none left
 *  you are on the Briefy tab: a refused task's `#…` was the only tab once none opened with the client. */
export const dropTab = (c: Cockpit, at: number): Cockpit => {
  const tabs = c.tabs.filter((_, i) => i !== at);
  return tabs.length === 0 ? { ...c, tabs, at: 0, front: true } : { ...c, tabs, at: Math.min(c.at > at ? c.at - 1 : c.at, tabs.length - 1) };
};

/** `^A n` and `^A p`: round the strip, because a strip you fall off the end of needs a second chord to come back.
 *  The Briefy tab is the strip's first stop: slot 0, then the worker tabs as 1…n. */
export const stepTab = (c: Cockpit, by: number): Cockpit => {
  const stops = c.tabs.length + 1;
  const next = ((c.front ? 0 : c.at + 1) + by + stops * Math.abs(by)) % stops;
  return next === 0 ? { ...c, front: true } : { ...c, at: next - 1, front: false };
};

/** `^A 0` is the Briefy tab; `^A 1` … `^A 9` the nth worker tab, or nothing when there is no nth. */
export const gotoTab = (c: Cockpit, n: number): Cockpit => (n === 0 ? { ...c, front: true } : n >= 1 && n <= c.tabs.length ? { ...c, at: n - 1, front: false } : c);

/** A click on a tab: the strip's ids are the tabs' own. */
export const selectTab = (c: Cockpit, id: string): Cockpit => {
  if (id === BRIEFY_TAB) return { ...c, front: true };
  const at = c.tabs.findIndex((t) => t.id === id);
  return at < 0 ? c : { ...c, at, front: false };
};

/** A click in a pane, or `h j k l`: the keys move there. */
export const focusPane = (c: Cockpit, id: string): Cockpit =>
  NAMED.has(id) || panesIn(tabOf(c).tree).includes(id) ? withTab(c, (t) => ({ ...t, focused: id })) : c;

/** **A named tab keeps the task it is named for** (task row 65): `⬢ #57` and `#57` are that task's own, and another
 *  worker picked while one is in front goes to the tab that is nobody's — the first plain one, or a new one (`showIn`)
 *  — rather than take its place under a name that no longer says what it shows. A split of it still shows what you put
 *  there, and a named tab still empty (`#…`, a CLI's own just opened) takes the task it was opened for. */
const namedFor = (tab: CockpitTab, pane: string, subject: string | null): boolean => {
  const first = panesIn(tab.tree)[0];
  const at: PaneAt = tab.panes[first ?? ''] ?? { subject: null, back: 0 };
  // **A reading tab is named for what it reads** (the repeat walk, 2026-11-28): `/report 3` opened one, and `/diff g1`
  // typed on the Briefy tab put the goal into it — its pane shows no worker, so it read as nobody's — and the goal's
  // diff stood beside the old report. Its pane is the reading's, never a free one (`engine/command-read.ts`).
  return subject !== null && tab.label !== undefined && pane === first && ((at.subject !== null && at.subject !== subject) || at.reading === true);
};

/** The tab that is nobody's, in front: the first plain one, or a new one. */
const nobodys = (c: Cockpit): Cockpit => {
  const plain = c.tabs.findIndex((t) => t.label === undefined);
  return plain < 0 ? newTab(c) : { ...c, at: plain };
};

/** What the focused pane is showing, set: a worker row clicked in the sidebar, a tab picked on the strip, or
 *  Esc letting the selection go. The pane's scrollback goes back to the live end with it — a new subject at the
 *  old offset opens somewhere in the middle of somebody else's output. */
export const showIn = (c: Cockpit, subject: string | null): Cockpit => {
  // **The Briefy tab never shows a worker**: a worker picked from anywhere — the crew, a `#12` in a reply, the
  // board's ⏎ — opens on the worker tab you were last on, or on a new one where there is none yet (2026-10-04).
  // **Letting the selection go leaves every tab alone**: written into a worker's pane, it was a tab of nothing (walk 3).
  if (subject === null || c.front) return subject === null ? c : showIn(c.tabs.length === 0 ? newTab(c) : { ...c, front: false }, subject);
  // **A worker with a tab of its own is shown there** (the owner, 2026-10-01: "both 1 and #N show the same room"):
  // picking it from the sidebar, the board or a `#N` goes to its tab rather than copying it into the one in front.
  const home = c.tabs.findIndex((t) => panesIn(t.tree).some((id) => t.panes[id]?.subject === subject));
  if (home >= 0 && home !== c.at) return { ...c, at: home };
  // **A named region never shows a worker** (P6): the dock is the conversation and the diff is a change, so a
  // worker row clicked while either has the keys lands in the pane above them — the first leaf of the tree —
  // rather than replacing the thing that was focused. Without this, clicking the crew from the dock put a
  // worker's terminal where the composer was.
  const tab = tabOf(c);
  const pane = NAMED.has(tab.focused) ? (panesIn(drawnTree(tab))[0] ?? tab.focused) : tab.focused;
  if (namedFor(tab, pane, subject)) return showIn(nobodys(c), subject);
  return withTab(c, (t) => ({ ...t, panes: { ...t.panes, [pane]: { subject, back: 0 } } }));
};

/** The pane at an id, with one field changed — creating the **diff pane's** entry when it has none. The diff is
 *  not a leaf of the tab's tree, so no reducer ever made it one and the wheel and PageUp both moved nothing
 *  there (§3). Every other id has to exist already: inventing panes the tree does not hold is how an id typo
 *  becomes a pane nobody can see. */
const withPane = (c: Cockpit, pane: string, f: (p: PaneAt) => PaneAt): Cockpit =>
  withTab(c, (t) => {
    const at = t.panes[pane] ?? (NAMED.has(pane) ? { subject: null, back: 0 } : undefined);
    return at === undefined ? t : { ...t, panes: { ...t.panes, [pane]: f(at) } };
  });

/** The selection moved: the focused pane shows it, and the **diff pane goes back to its own top** — a new
 *  task's diff opens at its summary, not wherever you had scrolled the last one to (§3) — and to its first
 *  column: nor slid sideways where the last one was. */
export const selectedIn = (c: Cockpit, subject: string | null): Cockpit => selectedSubject(c, subject, (shown) => withTab(withPane(shown, DIFF_PANE, (p) => leftTo({ ...p, back: 0 }, 0)), (tab) => ({ ...tab, boardLocal: {} })));

/** The diff's code slid `by` columns — right is more — from where it is **drawn**, held between its first column
 *  and how far the widest line in view runs past the field (`Room.wide`). From where it is drawn, because the
 *  drawing holds it too: a slide left behind by a scroll to shorter lines moves at once, with no slack to take up
 *  first. Where nothing in view is cut there is nothing to slide, and nothing changes. */
export const slidDiff = (c: Cockpit, by: number, room: Room, pane = DIFF_PANE): Cockpit => {
  const wide = room.wide ?? 0;
  return withPane(c, pane, (p) => leftTo(p, Math.max(0, Math.min(wide, Math.min(p.left ?? 0, wide) + by))));
};

/** What a pane holds and how much of it is on screen — what every write to `back` is clamped against (§8). */
export type PaneRoom = Readonly<Record<string, Room>>;
const roomIn = (rooms: PaneRoom, pane: string): Room => rooms[pane] ?? { total: 0, shown: 0 };

/** A region that is scrolled back stays where it is while rows arrive below it: the distance from the bottom
 *  grows by exactly what came in, and following resumes at 0. The transcript has had this rule since the floor
 *  (`loop.ts settle()`); the panes did not, so a running worker's pane moved under the pointer on every event
 *  (§2). One owner, both callers.
 *
 *  **Rows appended, not the row count** (§8). `back` is a distance from the *live end*, so a row arriving at the
 *  bottom pushes what you were reading one further back and nothing at the top changes that distance. The count
 *  said otherwise: a pane holds at most `WORKER.scrollbackRows`, so once the cap is reached a worker still
 *  printing appends at the bottom and drops at the top and `rows.length` does not move at all — the anchor then
 *  added nothing and the view drifted under the pointer. `appended` is the emulator's own monotonic count of
 *  rows retired off the top, which the cap does not touch.
 *
 *  **The drop is the clamp.** A view whose content has fallen off the far end of the scrollback cannot stay on
 *  it; clamping as it is written pins it to the oldest row the pane still has, rather than leaving `back`
 *  sitting above what the pane holds and eating notches on the way down. */
export const anchoredBack = (back: number, o: { readonly appended: number; readonly room: Room }): number =>
  back <= 0 ? back : clampBack(back + o.appended, o.room);

/** How many rows each pane had **ever** retired off its top on the last pass: the one number a pane at its cap
 *  still moves. `paneRowsOf` reads it off the daemon's answer; a pane drawing Briefy's own rows has none. */
export type PaneRows = Readonly<Record<string, number>>;

/** Every pane of the current tab, anchored against what had arrived a frame ago. */
export const anchorPanes = (c: Cockpit, was: PaneRows, now: PaneRows, rooms: PaneRoom): Cockpit => {
  const tab = tabOf(c);
  const moved = (id: string, at: PaneAt): PaneAt => anchored(at, Math.max(0, (now[id] ?? 0) - (was[id] ?? 0)), roomIn(rooms, id));
  const panes = Object.entries(tab.panes).map(([id, at]) => [id, moved(id, at), at] as const);
  // **The same cockpit when nothing moved.** Rebuilding it unconditionally made the caller's `!==` guard always
  // true, so every settle patched the state and threw away the memoised frame the anchor had just built — two
  // frame builds per settle on the keystroke path (R1, E36; R20 review).
  if (panes.every(([, now, was]) => now.back === was.back && now.unseen === was.unseen)) return c;
  return withTab(c, (t) => ({ ...t, panes: Object.fromEntries(panes.map(([id, now]) => [id, now])) }));
};

/** One region, anchored against the rows that arrived under it: it stays where it was, and what arrived below
 *  the window is **unseen** until it is read back down to (T62 row 2). At the live end nothing is either. */
const anchored = (at: PaneAt, appended: number, room: Room): PaneAt => {
  const back = anchoredBack(at.back, { appended, room });
  if (back <= 0) return backTo(at, back);
  const unseen = (at.unseen ?? 0) + appended;
  return unseen === 0 ? { ...at, back } : { ...at, back, unseen };
};

/** Which way `back` moves when you scroll **up** one row. A pane is a terminal: it opens at its live end, so
 *  reading upwards is reading further back. The diff pane is a **document**: it opens at its top, so reading
 *  upwards is reading less far down (§3, `scroll.ts`'s two anchors). One owner — the wheel, the page keys and
 *  copy mode all say "up" and none of them says which sign that is. */
const upIs = (pane: string, options: { readonly reading: boolean }): number => (options.reading || pane === DIFF_PANE || pane === BOARD_PANE ? -1 : 1);

/** `^A -` with the keys in the dock, or a click on its title: folded to its composer line and the status line,
 *  and back again. Unfolding a zoomed dock leaves the zoom alone — they are two different asks. On the Briefy tab
 *  it changes nothing: the conversation there is the tab and never folds, and a fold made there would land,
 *  unseen, on every worker tab. */
export const foldDock = (c: Cockpit): Cockpit => (c.front ? c : { ...c, dockCollapsed: !c.dockCollapsed });

/** `^A z` with the keys in the dock: the whole work area, so a long answer can be read. A zoomed dock is never
 *  also collapsed — the one hides the conversation and the other exists to show it. */
export const zoomDock = (c: Cockpit): Cockpit => ({ ...c, dockZoomed: !c.dockZoomed, dockCollapsed: false });

/** Copy mode's own arrows and the page keys: the focused region walks **upwards** by `up` rows, held inside what
 *  the region actually holds — clamped **as it is written**, so a notch back always moves the picture (§8). */
export const scrolled = (c: Cockpit, up: number, rooms: PaneRoom): Cockpit => {
  const pane = tabOf(c).focused;
  return scrolledIn(c, pane, up, roomIn(rooms, pane));
};

/** `^End` and `^L`: the region with the keys back at its live end, and nothing behind it unseen (T62 row 2). */
export const atLiveEnd = (c: Cockpit): Cockpit => taskRegion(c, tabOf(c).focused) ? boardLocalTo(c, { ...boardLocalOf(c), top: 0 }) : withFocusedPane(c, (p) => backTo(p, 0));

/** The wheel: **the pane under the pointer**, which is not always the pane with the keys (§3, "the wheel scrolls
 *  the region under the pointer"). Scrolling the focused one instead meant you had to click a pane before the
 *  wheel would touch it, which is not what a wheel does anywhere else. */
export const scrolledIn = (c: Cockpit, pane: string, up: number, room: Room): Cockpit =>
  scrollBoardTab(c, pane, up, room) ?? withPane(c, pane, (p) => backTo(p, clampBack(placeOf(tabOf(c).panes[pane], room) + up * upIs(pane, { reading: p.reading === true }), room)));

