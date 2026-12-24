// A retained cursor belongs to its resolved row; a wheel burst belongs to the pane that received it.
import { BOARD_PANE, DIFF_PANE, boardTabOf, sizedOf, tabOf } from '../ui/cockpit-tree.js';
import { boardMenuFits } from '../ui/screens/cockpit-live.js';
import { screenUp, type FrameInput } from '../ui/screens/frame.js';
import { topModal } from '../ui/modal-stack.js';
import { boardOf } from '../ui/screens/board-model.js';
import { boardIndex } from '../ui/screens/board-index.js';
import { laneClosed, selectedLane } from '../ui/screens/board-lanes.js';
import type { State } from './session.js';

const boardState = (was: State, next: State, project: string | null | undefined, subject: () => string | undefined): State => {
  const changed = project !== null && project !== subject();
  const briefy = next.ui.cockpit.briefy;
  const ui = changed ? { ...next.ui, cockpit: { ...next.ui.cockpit, briefy: {
    ...briefy, boardLocal: briefy.boardLocal?.board === undefined ? {} : { board: briefy.boardLocal.board },
    panes: { ...briefy.panes, [BOARD_PANE]: { subject: null, back: 0, ...briefy.panes[BOARD_PANE], left: 0 } },
  } } } : next.ui;
  const switched = tabOf(was.ui.cockpit).id !== tabOf(ui.cockpit).id
    || boardTabOf(was.ui.cockpit) !== boardTabOf(ui.cockpit)
    || was.ui.selected !== ui.selected;
  if (!changed && !switched && was.ui.boardAt === next.ui.boardAt) return next;
  const wheel = next.motion.wheel;
  return { ...next, ui: { ...ui, boardRest: undefined }, motion: { ...next.motion, wheel: { ...wheel, owed: { ...wheel.owed, [BOARD_PANE]: 0, [DIFF_PANE]: 0 } } } };
};

/** Editor and animation frames cannot change the row. Keep their keystroke-to-paint path free of model reads. */
const projectCanMove = (was: State, next: State): boolean =>
  (Object.keys(was.ui.cockpit.briefy.boardLocal ?? {}).length > 0 || (was.ui.cockpit.briefy.panes[BOARD_PANE]?.left ?? 0) > 0) && [
    was.tree !== next.tree, was.watched !== next.watched, was.screen.questions !== next.screen.questions, was.screen.elsewhere !== next.screen.elsewhere,
    was.extra.prs !== next.extra.prs, was.ui.boardAt !== next.ui.boardAt,
    was.ui.cockpit.boardView !== next.ui.cockpit.boardView,
  ].some(Boolean);

const restRowVisible = (f: FrameInput): boolean => {
  const b = boardOf(f, { focused: false });
  const row = b.rows[boardIndex(b.rows).positions.get(f.ui.boardRest?.key ?? '')?.pos ?? -1];
  return row !== undefined && !laneClosed(b.view, row.section, selectedLane(b.rows, b.at));
};
const restHidden = (f: FrameInput): boolean =>
  !sizedOf(f.ui, f.size.columns).diff || boardTabOf(f.ui.cockpit) !== 'board'
  || f.ui.cockpit.boardView?.peek !== undefined || f.ui.rowMenu !== null || screenUp(f) || topModal(f) !== null
  || !restRowVisible(f);

/** Arrows and an event that moves the selected item reveal its current lane before its inspector is read. */
const revealPicked = (was: State, next: State, frame: () => FrameInput): State => {
  if (next.ui.boardAt === null || (was.ui.boardAt === next.ui.boardAt && was.tree === next.tree)) return next;
  const b = boardOf(frame(), { focused: false });
  const section = selectedLane(b.rows, next.ui.boardAt);
  const view = next.ui.cockpit.boardView;
  if (section === undefined || view?.folded?.[section] !== true) return next;
  return { ...next, ui: { ...next.ui, cockpit: { ...next.ui.cockpit, boardView: { ...view, folded: { ...view.folded, [section]: false } } } } };
};

/** Animation ticks cannot hide a row; structural changes validate pending and active inspection alike. */
const restChecked = (next: State, p: Partial<State>, frame: () => FrameInput): State => {
  if (next.ui.boardRest === undefined || Object.keys(p).every((k) => k === 'now' || k === 'motion')) return next;
  return restHidden(frame()) ? { ...next, ui: { ...next.ui, boardRest: undefined } } : next;
};

export const boardSetter = (o: { readonly state: () => State; readonly write: (next: State) => void; readonly subject: () => string | undefined; readonly frame: () => FrameInput }): ((p: Partial<State>) => void) => (p) => {
  const was = o.state();
  const ui = p.ui ?? was.ui;
  const transcriptMoved = (was.ui.focus === 'transcript') !== (ui.focus === 'transcript');
  const next = { ...was, ...p, transcript_seq: was.transcript_seq + Number(transcriptMoved), ...(transcriptMoved ? { paged: null } : {}), ...(p.size === undefined ? {} : { ui: { ...ui, boardRest: undefined } }) };
  const project = projectCanMove(was, next) ? o.subject() : null;
  o.write(next);
  o.write(boardState(was, next, project, o.subject));
  o.write(revealPicked(was, o.state(), o.frame));
  // A folded, resized-away or covered board takes its sheet with it, before any input can dispatch it.
  const settled = o.state();
  if ((p.ui !== undefined || p.size !== undefined) && settled.ui.rowMenu?.kind === 'board' && !boardMenuFits(o.frame())) o.write({ ...settled, ui: { ...settled.ui, rowMenu: null } });
  o.write(restChecked(o.state(), p, o.frame));
};
