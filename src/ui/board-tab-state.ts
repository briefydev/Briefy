// The board shell's inner tabs extend the cockpit's existing per-tab state, including scroll writes.
import { BRIEFY_TAB, panesIn, showIn, tabOf, withTab, workerOfTab, type Cockpit, type CockpitTab } from './cockpit-tree.js';
import { clampBack, placeOf, type Room } from './screens/scroll.js';

export const BOARD_TABS = ['board', 'changes', 'review', 'checks'] as const;
export type BoardTab = typeof BOARD_TABS[number];
/** Named right regions, beside the work tree: Board on the project front, Changes on a worker tab. */
export const BOARD_PANE = 'board';
export const DIFF_PANE = 'diff';
/** Session state, never a kept split layout. */
export type BoardTabState = {
  readonly boardTab?: BoardTab;
  readonly boardLocal?: Partial<Readonly<Record<BoardTab, { readonly selected?: string; readonly top?: number; readonly whole?: boolean }>>>;
  /** Where one Esc goes back from the change a command opened here (`/diff`, `withWayBack`), and the subject it opened it
   *  for: a mark of the tab, not of the file list's place, so ↑/↓, the wheel and ⏎ in the list keep it. */
  readonly asked?: { readonly to: string; readonly of: string };
};
export const boardTabOf = (c: Cockpit): BoardTab => tabOf(c).boardTab ?? (c.front ? 'board' : 'changes');
export const selectBoardTab = (c: Cockpit, boardTab: BoardTab): Cockpit => withTab(c, (tab) => ({ ...tab, boardTab }));
export const boardLocalOf = (c: Cockpit): NonNullable<CockpitTab['boardLocal']>[BoardTab] => tabOf(c).boardLocal?.[boardTabOf(c)];
export const boardLocalTo = (c: Cockpit, local: NonNullable<ReturnType<typeof boardLocalOf>>): Cockpit =>
  withTab(c, (tab) => ({ ...tab, boardLocal: { ...tab.boardLocal, [boardTabOf(c)]: local } }));
export const taskRegion = (c: Cockpit, pane: string): boolean => pane === (c.front ? BOARD_PANE : DIFF_PANE) && boardTabOf(c) !== 'board';
/** The wheel's debt and the renderer read the same tab-local window. */
export const panePlace = (c: Cockpit, pane: string, room: Room): number =>
  taskRegion(c, pane) ? clampBack(boardLocalOf(c)?.top ?? 0, room) : placeOf(tabOf(c).panes[pane], room);
export const scrollBoardTab = (c: Cockpit, pane: string, up: number, room: Room): Cockpit | null =>
  taskRegion(c, pane) ? boardLocalTo(c, { ...boardLocalOf(c), top: clampBack(panePlace(c, pane, room) - up, room) }) : null;

/** Whether any pane of a tab shows a subject — the pane with the keys or not: a split tab holds several. */
const shows = (t: CockpitTab, subject: string): boolean => panesIn(t.tree).some((id) => t.panes[id]?.subject === subject);

/** **The way back from a change a command opened** (walk 6: `/diff g1` from the chat took three Esc presses home): the tab
 *  it was typed on — or the Briefy tab, where it replaced what this same tab showed — marked on the tab it opened on, for
 *  the subject it opened. None where the tab showed it already: there Esc steps back as it always did. */
export const withWayBack = (was: Cockpit, now: Cockpit, subject: string): Cockpit => {
  const from = tabOf(was).id;
  const to = from !== tabOf(now).id ? from : shows(tabOf(was), subject) ? null : BRIEFY_TAB;
  return to === null || now.front ? now : withTab(now, (t) => ({ ...t, asked: { to, of: subject } }));
};
/** The tab one Esc goes back to from the tab in front, or null: none marked, or the subject it was marked for gone from it. */
export const wayBackOf = (c: Cockpit): string | null => {
  const tab = tabOf(c);
  return c.front || tab.asked === undefined || !shows(tab, tab.asked.of) ? null : tab.asked.to;
};
/** The mark off a tab you left (`ui-patch.ts`): used once by Esc, or let go by any other way out. */
export const wayBackDropped = (c: Cockpit, id: string): Cockpit => ({ ...c, tabs: c.tabs.map((t) => (t.id === id ? withoutAsk(t) : t)) });
const withoutAsk = (t: CockpitTab): CockpitTab => {
  const { asked, ...rest } = t;
  return asked === undefined ? t : rest;
};

/** Selecting an existing home restores its cursor; only replacing a tab's subject resets its panes. */
export const selectedSubject = (c: Cockpit, subject: string | null, reset: (shown: Cockpit) => Cockpit): Cockpit => {
  const shown = showIn(c, subject);
  const previous = { ...c, front: shown.front, at: shown.at };
  return workerOfTab(previous) === subject ? shown : reset(shown);
};
