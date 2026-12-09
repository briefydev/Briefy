// How a patch lands on the client's state (moved out of `session.ts` at the 300-line cap, R6): the selection moves the
// pane that shows it, and a tab brought to the front remembers the one it took over from — what `^A ;` goes back to
// (task row 80: with many agents open, the one you were just on is the one you want again, and its number is long gone
// from your head). Every way to a tab — a chord, a click, a board row, a card — is a patch, so this is the one place.
import { isGoalRef } from '../core/goal.js';
import { selectedIn, tabOf, workerOfTab, type Cockpit } from './cockpit-tree.js';
import { wayBackDropped } from './board-tab-state.js';
import type { Ui } from './keymap.js';

/** The tab in front, by its id: the Briefy tab's own while it has the screen. */
const frontOf = (c: Cockpit): string => tabOf(c).id;

/** The selection and the focused pane are one fact said twice: `selected` is what every command, card and review
 *  already reads, and a pane has to know what it is showing. So a patch that moves the selection moves the focused
 *  pane with it — and the diff pane back to its own summary (§3) — unless the patch is itself the cockpit's, which
 *  already said where things are. Without this a click on a worker row changed the selection and no pane changed. */
export const patchedUi = (ui: Ui, p: Partial<Ui>, now?: number): Ui => {
  const moved = p.selected !== undefined && p.cockpit === undefined ? { cockpit: selectedIn(ui.cockpit, p.selected) } : {};
  const draft = p.newTask !== undefined && p.newDraft === undefined ? { newDraft: null } : {};
  const patched: Ui = { ...ui, ...p, ...moved, ...draft };
  const changed = projectRow(ui, patched);
  const next = ui.cockpit.front && !changed.cockpit.front && now !== undefined ? { ...changed, cockpit: { ...changed.cockpit, boardSeen: now } } : changed;
  return frontOf(next.cockpit) === frontOf(ui.cockpit) ? inPlace(ui, next) : { ...next, tabBefore: frontOf(ui.cockpit), cockpit: arrived(wayBackDropped(next.cockpit, frontOf(ui.cockpit))) };
};

/** A goal written into the tab in front — an unnamed worker's tab takes the subject in place (`showIn`) — is an arrival too. */
const inPlace = (was: Ui, next: Ui): Ui => (atGoal(next.cockpit) && workerOfTab(next.cockpit) !== workerOfTab(was.cockpit) ? { ...next, cockpit: goalOpen(next.cockpit) } : next);

/** The project row can move while its Changes tab is hidden; returning must not revive the old cursor. */
const projectRow = (was: Ui, next: Ui): Ui =>
  was.boardAt === next.boardAt ? next : { ...next, cockpit: { ...next.cockpit, briefy: { ...next.cockpit.briefy, boardLocal: {} } } };
/** A worker's tab is the worker, full height: you arrive at one with the dock folded (the owner, 2026-09-24; again
 *  2026-10-13: "briefy composer is still visible in worker"). The fold is one flag for every tab, so a dock opened by
 *  an answer on one tab stayed open on each tab after it, and the line under the worker with it (`breakpoint.ts
 *  barAlone` hides only a folded one). A tab with no worker keeps the dock: there the conversation is all it shows.
 *  **A goal's tab is no worker's** (walk 6: `/diff g1` folded the chat beside it): a goal runs none (`stream-pane.ts
 *  emptyRows`), so you arrive at its change with the chat open beside it — the one flag may still be folded from a
 *  worker's tab or the first open — and the next line is typed where you can see it. */
const arrived = (c: Cockpit): Cockpit => {
  if (atGoal(c)) return goalOpen(c);
  return workerOfTab(c) === null || (c.dockCollapsed && !c.dockZoomed) ? c : { ...c, dockCollapsed: true, dockZoomed: false };
};
const atGoal = (c: Cockpit): boolean => isGoalRef(workerOfTab(c) ?? '');
const goalOpen = (c: Cockpit): Cockpit => (c.dockCollapsed ? { ...c, dockCollapsed: false } : c);
