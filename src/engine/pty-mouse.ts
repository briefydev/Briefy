// The mouse, the program's (task row 7): a worker's terminal that asked for mouse reports (`vt-talk.ts`) is sent
// them while its keys are yours — a click, a drag, the wheel over its own cells, encoded the way it asked, at the
// cell of *its* screen the pointer is on. Shift stays the emulator's own selection (zellij's rule), a drag already
// holding a hairline stays the hairline's, and a program that asked for nothing is scrolled by Briefy as before.
import { keysCall } from '../core/rpc.js';
import { mouseBytes, type Said } from '../core/vt-talk.js';
import { tabOf } from '../ui/cockpit-tree.js';
import { overTerminal } from '../ui/modal-stack.js';
import type { Mouse } from '../ui/mouse.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { paneRects, terminalCellAt } from '../ui/screens/cockpit-panes.js';
import type { Rects } from '../ui/screens/layout.js';
import type { Session } from './session.js';

/** The wheel's own codes: up and down, then the other axis' left and right. */
const WHEEL = { up: 64, down: 65, left: 66, right: 67 } as const;

type Target = { readonly taskId: string; readonly cell: { readonly row: number; readonly col: number }; readonly said: Pick<Said, 'mouse' | 'sgr'> };

/** The attached program's cell under the pointer, when it asked for the mouse and the pointer is its to give — never
 *  while a dialog you opened is up over it: the dialog has the pointer as it has the keys (`modal-stack.ts
 *  overTerminal`). A click on the `+` box over a room went into the CLI under it (2026-10-01). */
const targetOf = (s: Session, at: Mouse, rects: Rects): Target | null => {
  const st = s.state();
  const taskId = st.ui.attached;
  if (taskId === null || st.ui.focus !== 'pty' || at.shift || st.ui.dragging !== null || st.ui.selecting !== null || overTerminal(s.frame())) return null;
  const screen = st.extra.screens[taskId];
  if (screen === undefined || screen.mouse.tracking === 0) return null;
  const cell = cellUnder(s, { taskId, rects, x: at.column, y: at.row, rows: screen.size.rows });
  return cell === null ? null : { taskId, cell, said: { mouse: screen.mouse.tracking, sgr: screen.mouse.sgr } };
};

/** The cell of the program's own screen at a screen cell, on the pane the frame drew that program in. */
const cellUnder = (s: Session, o: { readonly taskId: string; readonly rects: Rects; readonly x: number; readonly y: number; readonly rows: number }): Target['cell'] | null => {
  const view = cockpitFrom(s.frame());
  const tab = tabOf(s.state().ui.cockpit);
  const id = Object.keys(tab.panes).find((p) => tab.panes[p]?.subject === o.taskId);
  const pane = view.panes.find((p) => p.id === id);
  const rect = paneRects(view.tree, o.rects.work).find((p) => p.id === id)?.rect;
  return pane === undefined || rect === undefined ? null : terminalCellAt(pane, rect, o);
};

const buttonOf = (at: Mouse): number => {
  if (at.kind !== 'wheel') return at.button;
  if (at.sideways) return at.wheelUp ? WHEEL.left : WHEEL.right;
  return at.wheelUp ? WHEEL.up : WHEEL.down;
};

/** A press a dialog over the terminal took (`targetOf`): its release is the dialog's too, even when the press closed
 *  the dialog and the pointer is the program's again by the time the button comes up — sent on alone, the program
 *  would hear a button released that it never heard pressed. One per pointer (`pointing.ts`). */
export type PressLatch = { over: boolean };

/** Whether the report was the program's: sent to it as the bytes it asked for, or consumed — a move it did not ask
 *  to hear is still over its cells, and nothing of Briefy's is under them. */
export const toTerminal = (s: Session, at: Mouse, o: { readonly rects: Rects; readonly call: (method: string, params?: unknown) => void; readonly latch: PressLatch }): boolean => {
  if (o.latch.over && at.kind === 'up') {
    o.latch.over = false;
    return false;
  }
  const t = targetOf(s, at, o.rects);
  if (t === null && at.kind === 'down') o.latch.over = overTerminal(s.frame());
  if (t === null) return false;
  const bytes = mouseBytes(t.said, { kind: at.kind, button: buttonOf(at), ...t.cell });
  if (bytes.length > 0) o.call('task.keys', keysCall(t.taskId, bytes));
  return true;
};
