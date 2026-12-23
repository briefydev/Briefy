// The pointer's shape (task row 71, the owner 2026-10-06: "shouldnt we show cusor pointer for allickable things"):
// what a press under the pointer would do, said before it is done — a hand over whatever a click acts on, the
// text beam over the line you type into, the arrow over everything else. Read off the hit test the press reads
// (`targetAt`) and through the gates the press goes through (R7), so the pointer never promises a click that does
// nothing: a row of a pane without the keys wears the arrow, because the first press there only gives the pane
// the keys. The resize arrows over a grip stay the painter's (T20).
//
// The hand existed since 2026-09-05 but read only the old board's painted rows, so on the cockpit it never showed.
//
// **When it is asked.** On every move and every release, and on the next frame after anything that changed the
// cockpit's own state or the terminal's size — a key, a click, a resize — because what lies under a resting
// pointer can change without it moving. A frame that only streamed a worker's text does not ask: the next move does.
import { BOARD_PANE, DIFF_PANE, DOCK_PANE, boardTabOf, foldDock, tabOf, type Cockpit } from '../ui/cockpit-tree.js';
import { NO_KEYS, type KeyContext } from '../ui/keymap.js';
import type { RowHit } from '../ui/paint/model.js';
import { popupPress, pressFor } from '../ui/pointer-dialog.js';
import { targetAt, type Target } from '../ui/screens/cockpit-hit.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { stripScrollBy } from '../ui/screens/cockpit-tabs.js';
import type { View } from '../ui/screens/cockpit.js';
import { screenUp } from '../ui/screens/frame.js';
import { clickable } from '../ui/screens/hover.js';
import { besideOpen, layout } from '../ui/screens/layout.js';
import { composerTakes } from './dialog-pointer.js';
import type { Painter, Shape } from './paint.js';
import type { Session, State } from './session.js';

type Cell = { readonly row: number; readonly column: number };

/** The rows a press acts on, by where they are drawn: the diff folds a file or reaches its edit, the conversation
 *  folds a call, copies a block or opens a task (`presses.ts`), a worker's pane folds a call or opens a file. */
const DIFF_ACTS: ReadonlySet<RowHit['kind']> = new Set(['fold', 'file']);
const DOCK_ACTS: ReadonlySet<RowHit['kind']> = new Set(['call', 'copy', 'task', 'picture']);
const WORK_ACTS: ReadonlySet<RowHit['kind']> = new Set(['call', 'file', 'picture']);
const BOARD_ACTS: ReadonlySet<RowHit['kind']> = new Set(['board', 'board-details']);

type PaneRow = Extract<Target, { kind: 'paneRow' }>;

/** What a press on a row of a pane's own content does — the gate `pointing.ts rowPressed` runs and the pointer
 *  reads (R7): `focus` where the pane has not the keys, `act`, or nothing. The first press on a pane without the
 *  keys only gives it them (zellij's rule; lazygit staged files by accident for years). A board row, a picture and a
 *  row of the diff act at once: lighting a board row acts on nothing, a picture grows, shrinks or opens in the
 *  system's viewer, and the diff never takes the keys from a click. */
export const rowPress = (t: PaneRow, c: Cockpit): 'act' | 'focus' | null => {
  const atOnce = BOARD_ACTS.has(t.hit.kind) || t.hit.kind === 'board-lane' || t.hit.kind === 'picture' || t.pane === DIFF_PANE;
  if (!atOnce && tabOf(c).focused !== t.pane) return 'focus';
  return acts(t, c) ? 'act' : null;
};

/** Whether a press on the row acts, once the keys are where it needs them. */
const acts = (t: PaneRow, c: Cockpit): boolean => {
  if (t.hit.kind === 'board-lane') return true;
  return rowActs(t, c);
};
const rowActs = (t: PaneRow, c: Cockpit): boolean => {
  const { hit, pane } = t;
  if (BOARD_ACTS.has(hit.kind)) return true;
  if (pane === DIFF_PANE || pane === BOARD_PANE && boardTabOf(c) === 'changes') return DIFF_ACTS.has(hit.kind);
  if (pane === DOCK_PANE) return DOCK_ACTS.has(hit.kind);
  if (hit.kind === 'task') return true;
  return WORK_ACTS.has(hit.kind) && (tabOf(c).panes[pane]?.subject ?? null) !== null;
};

/** What a target's shape is read against: the cockpit's own state, the view the hit test read and the size it read
 *  it at, and the keys' context — built only for the two kinds that ask it, a dialog and the line you type into. */
type Over = { readonly cockpit: Cockpit; readonly view: View; readonly size: State['size']; readonly keys: () => KeyContext };

/** The line you type into: the beam where a press puts the caret, a hand on a row of a picker drawn in its place,
 *  the arrow where a worker holds the keys (`dialog-pointer.ts composerTakes`). */
const composerShape = (row: number, o: Over): Shape => {
  const takes = composerTakes(o.view.dock?.strip.composer ?? null);
  if (takes === 'caret') return 'text';
  return takes === 'pick' && popupPress(o.keys(), row) !== null ? 'hand' : 'arrow';
};

/** Where the tab strip stands, through the arithmetic that drew it and that a press on `<` or `>` reads (R7). */
const stripAt = (o: Over): number => stripScrollBy(o.view.tabs, layout(o.size.cols, o.size.rows, { ...o.view.geometry, diff: besideOpen(o.view) }).tabbar, 0);

const HAND = (): Shape => 'hand';
const ARROW = (): Shape => 'arrow';

/** Every kind the hit test answers, named, so a new kind cannot be added without saying what the pointer is over
 *  it. A pane's blank rows only take the keys, the space around a menu only closes it, and a rule moves only by
 *  its grip (`acted` in `pointing.ts`): the arrow, all of them. A dialog's part is a hand where a press is the
 *  key that part answers to (`pressFor`); its chrome swallows a press, and a press outside it is Esc. */
const SHAPES: Readonly<Record<Target['kind'], (t: Target, o: Over) => Shape>> = {
  repo: HAND, worker: HAND, crewCount: HAND, settledFold: HAND, tab: HAND, gear: HAND, agents: HAND, exit: HAND, newRepo: HAND,
  collapse: HAND, diffFold: HAND, diffUnfold: HAND, boardTab: HAND, menuItem: HAND, bar: HAND, paneHere: HAND, paneClose: HAND,
  // A fold or a scroll with nowhere to go is drawn quiet and wears the arrow: the dock does not fold on the Briefy
  // tab, where it is the whole surface (`foldDock`), and the strip's `<` at its start moves nothing.
  dockTitle: (_t, o) => (foldDock(o.cockpit) === o.cockpit ? 'arrow' : 'hand'),
  stripScroll: (t, o) => (t.kind === 'stripScroll' && t.to !== stripAt(o) ? 'hand' : 'arrow'),
  pane: ARROW, menuAway: ARROW, menuBlank: ARROW, sidebarEdge: ARROW, divider: ARROW, splitBorder: ARROW, diffEdge: ARROW, dockEdge: ARROW,
  paneRow: (t, o) => (t.kind === 'paneRow' && rowPress(t, o.cockpit) === 'act' ? 'hand' : 'arrow'),
  modal: (t, o) => (t.kind === 'modal' && t.at.hit.kind !== 'away' && pressFor(o.keys(), t.at, { modal: o.view.modals?.at(-1) ?? null }) !== null ? 'hand' : 'arrow'),
  composer: (t, o) => (t.kind === 'composer' ? composerShape(t.row, o) : 'arrow'),
};

/** The shape over one target of the cockpit, or the arrow over nothing. */
const shapeOf = (t: Target | null, o: Over): Shape => (t === null ? 'arrow' : SHAPES[t.kind](t, o));

/** The pointer's hand for one client: the cell it was last over and the shape worn there, with the cockpit state
 *  and the size it was read against, so the first frame after a change reads it again. */
export const createHand = (s: Session, painter: Painter): { readonly over: (at: Cell, t: Target | null, view: View) => void; readonly away: (at: Cell) => true; readonly screen: (at: Cell) => void } => {
  let last: { readonly at: Cell; readonly ui: State['ui']; readonly size: State['size']; readonly shape: Shape } | null = null;
  const keep = (at: Cell, shape: Shape): Shape => {
    const st = s.state();
    last = { at, ui: st.ui, size: st.size, shape };
    return shape;
  };
  const context = (view: View): Over => ({ cockpit: s.state().ui.cockpit, view, size: s.state().size, keys: () => s.keyContext('', NO_KEYS) });
  /** A named screen drawn over the cockpit answers for itself: the hand is over one of its rows a press picks
   *  (`hover.ts clickable`), never over the cockpit hidden under it. */
  const read = (at: Cell): Shape => {
    const f = s.frame();
    if (screenUp(f)) return clickable(painter.lastPlan(), at) ? 'hand' : 'arrow';
    const view = cockpitFrom(f);
    return shapeOf(targetAt(view, at.column, at.row, s.state().size), context(view));
  };
  painter.shapeFrom(() => {
    if (last === null) return 'arrow';
    const st = s.state();
    return last.ui === st.ui && last.size === st.size ? last.shape : keep(last.at, read(last.at));
  });
  const wear = (at: Cell, shape: Shape): void => {
    keep(at, shape);
    painter.repoint();
  };
  return {
    /** A bare move or a release over the cockpit, with the target and the view the pointer already read. */
    over: (at, t, view) => {
      wear(at, shapeOf(t, context(view)));
    },
    /** Over a program's own terminal, which has the pointer (`pty-mouse.ts`): the arrow. True: the report is spent. */
    away: (at) => {
      wear(at, 'arrow');
      return true;
    },
    /** A move over a named screen. A grip lit and a row lifted before the screen opened go out with it: neither is
     *  drawn now, and a lit grip would keep the resize arrows over the screen. */
    screen: (at) => {
      const { ui } = s.state();
      if (ui.grip !== null || ui.hover !== null) s.patch({ grip: null, hover: null });
      wear(at, read(at));
    },
  };
};
