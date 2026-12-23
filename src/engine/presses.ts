// A press on a row that stands for something (T18 rows 2–3, T19 rows 6–7), one function each for the click and
// for Enter on the hovered row (R7): a worker's call folds open or shut, keyed by its task; the dock's own rows —
// the `why ▸` under an answer, a code block's caption, a task id, a goal id — fold, copy, select and report. Split from
// `pointing.ts` at the 300-line cap (R6); the pointer routes here, this decides what a press does.
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { targetAt } from '../ui/screens/cockpit-hit.js';
import { DOCK_PANE, tabOf } from '../ui/cockpit-tree.js';
import { FRONT } from '../ui/conversation.js';
import type { RowHit } from '../ui/paint/model.js';
import { flashed } from './motion.js';
import { openTask } from './room-open.js';
import { isGoalId } from '../core/goal.js';
import type { Session } from './session.js';

/** What a press may do beyond the row: copy a block's lines, and take a terminal's keys — the bar's attach word. */
type Press = { /** A picture opened outside the terminal. */ readonly picture: (png: string) => void; readonly copy: (text: string) => void; readonly attach: () => void; /** A line run as if typed: a goal's id opens its report. */ readonly run: (line: string) => void };

/** The fold flipped from what was drawn, keyed by the task and the call — and the row lit for the frames a
 *  state flash lasts, in the same map the sidebar's mark reads (the critic's press acknowledgement). The keys
 *  never meet: a task's flash is its bare id, a row's carries the colon. One function for the click and for
 *  Enter on the hovered row (T18, R7). */
export const foldCall = (s: Session, subject: string, hit: { readonly id: string; readonly open: boolean; readonly next?: boolean | null; readonly disclosure?: true }): boolean => {
  const key = `${subject}:${hit.id}${hit.disclosure === true ? ':command' : ''}`;
  const st = s.state();
  // The row says what a press sets where it has three states (T18 row 2); `null` is the default again.
  const next = hit.next === undefined ? !hit.open : hit.next;
  const { [key]: was, ...rest } = st.ui.callFolds;
  s.patch({ callFolds: next === null ? rest : { ...rest, [key]: next } });
  if (s.alive && was !== next) s.set({ motion: flashed(st.motion, `${subject}:${hit.id}`, 'accent') });
  return true;
};

/** A picture pressed: grown or shrunk where it stands, or opened outside the terminal. */
export const pressPicture = (s: Session, subject: string, hit: Extract<RowHit, { kind: 'picture' }>, open: Press['picture']): boolean => {
  if (hit.fold !== undefined) return foldCall(s, subject, hit.fold);
  open(hit.png);
  return true;
};

/** Enter on the row the pointer rests on (T18 rows 2–3): the press a click there would be, on the pane the
 *  hover named — never the selection, which may be another worker. */
export const pressHovered = (s: Session, o: Press): void => {
  const st = s.state();
  const h = st.ui.hover;
  if (h === null) return;
  // The hit is read off the frame as it stands, not off the hover as it was set: a press changes what the row
  // says a press does next (`RowHit.next`), and the hover was patched before that.
  const t = targetAt(cockpitFrom(s.frame()), h.column, h.row, { cols: st.size.cols, rows: st.size.rows });
  if (t?.kind !== 'paneRow') return;
  if (t.pane === DOCK_PANE) {
    dockRowPressed(s, t.hit, o);
    return;
  }
  const subject = tabOf(st.ui.cockpit).panes[t.pane]?.subject ?? null;
  if (subject !== null) workerRowEntered(s, subject, t.hit, o);
};
const workerRowEntered = (s: Session, subject: string, hit: RowHit, o: Press): void => {
  if (hit.kind === 'call') foldCall(s, subject, hit);
  if (hit.kind === 'picture') pressPicture(s, subject, hit, o.picture);
};

/** A row of the dock's own conversation (T19 rows 6–7): `why ▸` folds open or shut in the front's own key, a code
 *  block's caption copies its lines, a task id opens the task (`room-open.ts openTask`). One function for the click
 *  and for Enter on the hovered row (R7). */
export const dockRowPressed = (s: Session, hit: RowHit, o: Press): boolean => {
  if (hit.kind === 'call') return foldCall(s, FRONT, hit);
  if (hit.kind === 'picture') return pressPicture(s, FRONT, hit, o.picture);
  if (hit.kind === 'copy') {
    o.copy(hit.text);
    return true;
  }
  if (hit.kind !== 'task') return false;
  if (!isGoalId(hit.id)) return openTask(s, o.attach, hit.id);
  // A goal has no row to select (the owner's pick, 2026-10-22): its id opens what `/report` says of it.
  o.run(`/report ${hit.id}`);
  return true;
};
