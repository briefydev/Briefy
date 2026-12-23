// **The dock and the dialogs over it** (split out of `cockpit-live.ts` at the 300-line cap, R6): the dialogs laid out to the
// widths the dock leaves them, and the dock told how tall the card tray stands over it this frame (`glass-box.ts`), so
// the conversation gives those rows up. One reading for the frame and for the wheel's room (R7).
import type { CockpitTab } from '../cockpit-tree.js';
import { cardField, composerBox, dockField, talkRoom, type Dock } from './cockpit-dock.js';
import { dialogColsOf, trayFull, whereOf } from './cockpit-dialog.js';
import { modalsOf } from './cockpit-modals.js';
import { dockOf } from './cockpit-talk.js';
import { MENU_ROWS } from './dialog.js';
import { between } from './glass.js';
import { RISE_KEEP, type layout } from './layout.js';
import type { Modal } from './cockpit.js';
import type { FrameInput } from './frame.js';

/** The dock and the dialogs, with the card tray's rows on the dock (R7: the frame and the wheel's room read this one). */
export const dockAndModals = (f: FrameInput, tab: CockpitTab, r: ReturnType<typeof layout>): { readonly dock: Dock; readonly modals: readonly Modal[] } => {
  const bare = dockOf(f, tab, r.dock);
  const modals = modalsOf(f, widthsOf(f, r, bare));
  return { dock: trayed(f, r, bare, modals.at(-1)), modals };
};

/** **The card's height this frame** (`glass-box.ts`), on the dock that makes room for it: from the composer's own box to the
 *  card whole, as far as it has grown on the motion clock — or, its card gone, back to that box (`motion.ts`). A card that
 *  steps back for a line you are typing is gone at once. No card and nothing sinking: the dock as it was. */
const trayed = (f: FrameInput, r: ReturnType<typeof layout>, dock: Dock, top: Modal | undefined): Dock => {
  if (top?.tray === undefined) return sinking(f, r, dock);
  const way = f.motion.tray;
  const full = trayFull(top, whereOf(r, { cols: f.size.columns, rows: f.size.rows }, dock));
  return { ...dock, tray: between(dock.box ?? 0, full, way.open ? way : { ...way, grow: 1 }) };
};

/** A card on its way back into the composer's box, with its words. Settled shut nothing is built for it. */
const sinking = (f: FrameInput, r: ReturnType<typeof layout>, dock: Dock): Dock => {
  const { card, ...way } = f.motion.tray;
  if (way.open || way.grow >= 1 || f.ui.cardKeys?.held === true) return dock;
  const box = composerBox(dock, r.dock);
  const left = between(between(box, way.rows, { ...way, grow: way.part ?? 1 }), box, way);
  return left > 0 ? { ...dock, tray: left, ...(card === undefined ? {} : { leaving: card }) } : dock;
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
  return { cols: dialogColsOf(r, f.size.columns), dock: cardField(dock, dockField(r.dock)), menuRoom: Math.min(MENU_ROWS, Math.max(inside, over)) };
};
