// Which regions a write to the client's own state **scrolled** (the owner, 2026-11-11): the scroll mark is lit
// only while its region moves under your hand (`screens/scroll.ts GLOW`), so the one place that writes the state
// (`engine/session.ts patch`) asks here what moved. Pure, and it reads nothing but the two states.
//
// A pane held in place while rows arrive under it also changes its `back` (`cockpit-tree.ts anchored`) — the
// picture did not move, and what arrived is counted `unseen`. A scroll never adds to `unseen`, so that is the
// line between the two.
import { BOARD_PANE, DIFF_PANE, boardLocalOf, tabOf, type CockpitTab, type PaneAt } from './cockpit-tree.js';
import type { Ui } from './keymap.js';

type At = Pick<Ui, 'cockpit' | 'cockpitAt' | 'selected'>;

const HALVES = ['repos', 'workers'] as const;
/** A named region — the dock, the diff — keeps no place until it is first scrolled: it opened where it is. */
const OPENED: PaneAt = { subject: null, back: 0 };

const moved = (from: PaneAt, to: PaneAt): boolean => from.subject === to.subject && from.back !== to.back && (to.unseen ?? 0) <= (from.unseen ?? 0);

/** The panes of a tab whose place moved; a pane the tab did not have before is new, not scrolled. */
const panesMoved = (before: CockpitTab, after: CockpitTab): readonly string[] =>
  Object.entries(after.panes).flatMap(([id, to]) => {
    const from = before.panes[id] ?? (to.subject === null ? OPENED : null);
    return from !== null && moved(from, to) ? [id] : [];
  });

/** The board's or the changes' own list (`board-tab-state.ts`), which keeps its place apart from the panes. */
const listMoved = (was: At, now: At): boolean => tabOf(was.cockpit).boardTab === tabOf(now.cockpit).boardTab && (boardLocalOf(was.cockpit)?.top ?? 0) !== (boardLocalOf(now.cockpit)?.top ?? 0);

/** The regions scrolled between two states, by the ids the wheel and the frame know them by: a pane's own, the
 *  dock's, the diff's or the board's, and a sidebar half's name. Another tab, or another task selected, is a
 *  different picture and not a scroll of this one. */
export const scrolledRegions = (was: At, now: At): readonly string[] => {
  const halves = HALVES.filter((half) => was.cockpitAt[half] !== now.cockpitAt[half]);
  if (was.cockpit === now.cockpit) return halves;
  const before = tabOf(was.cockpit);
  const after = tabOf(now.cockpit);
  if (before.id !== after.id || was.cockpit.front !== now.cockpit.front || was.selected !== now.selected) return halves;
  const list = now.cockpit.front ? BOARD_PANE : DIFF_PANE;
  return [...halves, ...panesMoved(before, after), ...(listMoved(was, now) ? [list] : [])];
};
