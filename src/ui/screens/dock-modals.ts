// **The dock and the dialogs over it** (split out of `cockpit-live.ts` at the 300-line cap, R6): the dialogs laid out to the
// widths the dock leaves them, and the dock told how tall the card tray stands over it this frame (`glass-box.ts`), so
// the conversation gives those rows up. One reading for the frame and for the wheel's room (R7).
import type { CockpitTab } from '../cockpit-tree.js';
import { dockField, talkRoom, type Dock } from './cockpit-dock.js';
import { dialogColsOf, trayFull, whereOf } from './cockpit-dialog.js';
import { modalsOf } from './cockpit-modals.js';
import { dockOf } from './cockpit-talk.js';
import { MENU_ROWS } from './dialog.js';
import { extent } from './glass.js';
import { RISE_KEEP, type layout } from './layout.js';
import type { Modal } from './cockpit.js';
import type { FrameInput } from './frame.js';

/** The dock and the dialogs, with the card tray's rows on the dock (R7: the frame and the wheel's room read this one). */
export const dockAndModals = (f: FrameInput, tab: CockpitTab, r: ReturnType<typeof layout>): { readonly dock: Dock; readonly modals: readonly Modal[] } => {
  const bare = dockOf(f, tab, r.dock);
  const modals = modalsOf(f, widthsOf(f, r, bare));
  return { dock: trayed(f, r, bare, modals.at(-1)), modals };
};

/** **The card tray's height this frame** (`glass-box.ts`), on the dock that makes room for it: the card grown whole times
 *  how far it has grown on the motion clock — or, its card gone, how far its glass has still to shrink (`motion.ts`). No
 *  tray and nothing shrinking: the dock as it was. */
const trayed = (f: FrameInput, r: ReturnType<typeof layout>, dock: Dock, top: Modal | undefined): Dock => {
  const way = f.motion.tray;
  if (top?.tray === undefined) {
    // Settled shut, or no card to shrink from: nothing is drawn, and nothing is built for it on a frame at rest.
    if (way.open || way.grow >= 1) return dock;
    const left = Math.round(way.rows * extent(way, { open: false }));
    return left > 0 ? { ...dock, tray: left, ...(way.card === undefined ? {} : { leaving: way.card }) } : dock;
  }
  return { ...dock, tray: Math.round(trayFull(top, whereOf(r, { cols: f.size.columns, rows: f.size.rows }, dock)) * extent(way, { open: true })) };
};

/** What the dialogs are laid out to: the screen's columns — every dialog but a card is centred on the whole of it, or on
 *  the chat's columns beside an open side pane, and laid out to those (`cockpit-dialog.ts dialogCols`) — and,
 *  for the `/` menu and the card tray (`cockpit-modals.ts modalsOf`), the dock's inner columns and the most rows the menu may take:
 *  the dock's conversation rows, or — where those are fewer — the pane's rows above the dock, which the block
 *  stands on when the dock cannot hold it (`cockpit-dock.ts aboveIn`), less the pane's title and a row under it
 *  (`RISE_KEEP`), and never past `MENU_ROWS`. Notices overlay content and take no menu rows.
 *  It was the dock's rows alone, and a dock with four to give listed two commands over a worker pane (task row
 *  62, 2026-10-04). One reading for the frame and for the wheel's room (R7). */
const widthsOf = (f: FrameInput, r: ReturnType<typeof layout>, dock: Dock): Parameters<typeof modalsOf>[1] => {
  const inside = talkRoom(dock, r.dock);
  const over = r.dock.y - r.work.y - RISE_KEEP;
  return { cols: dialogColsOf(r, f.size.columns), dock: dockField(r.dock), menuRoom: Math.min(MENU_ROWS, Math.max(inside, over)) };
};
