// Where a dialog lands and what its rows are (§0's modal, §1, §6): the grammar (`dialog.ts`) in its box
// (`dialog-box.ts`), laid out over the screen, windowed when it is longer than the room, and read back by the
// pointer row for row. Split out of `cockpit.ts` at the 300-line cap (R6) — that file decides where the regions
// are, and this one where one dialog is.
//
// **Every card lands in one place: the tray** (the owner, 2026-10-14, replacing 2026-09-25's "the modal should be always
// centered of the briefy PTY screen"). A card — a plan, a permission, a question, the git card, a key — takes
// the composer's place, as wide as it and with its foot on the same row (`glass-box.ts drawTray`): there is one box, and
// your own words are typed in the card's row. A card used to have three homes — the dock's rows above the composer where they had room
// (T19 row 5), floating over the panes where they did not, and the plan's own dialog — and which one you got depended on
// how many rows the conversation had free that moment. The tray is one home whatever the rows: what is asked scrolls,
// the answers stay pinned at its foot. Only the place and the glass changed; the rows are the reference CLI's own.
//
// **Every other dialog is centred** on the **whole screen** — the sidebar included — at the one width every dialog is
// laid out to, and narrower where its rows need less; the usage card is glass over the bar's gauge it opened from, and
// `+` is its capsule. **Beside an open side pane it is centred on the chat's own columns** (the owner, 2026-11-12:
// "looks a bit off when right pane is opened make it adaptive"): the middle of the whole screen is not the middle of
// what is left of it, so the box stood against the board's border. **There it is laid out to the chat's columns too**
// (`dialogCols`): laid out to the screen's, a hundred-column `/report` or welcome card stood over half the board at 156
// columns, the board's cut rows showing to its right (the first-time walk, 2026-11-28). Only a chat too narrow for a
// dialog's rows (`BESIDE_LEAST`) leaves it the whole screen. None reaches the composer: a dialog is held above the dock's foot, centred where
// it fits, lifted where it would reach down into it, and windowed where even the whole screen above it is too short.
//
// **The window is `scroll.ts`'s, not a second one.** A dialog is a *document* — it opens at its top and is read
// downwards — so its `scroll` is the same `back` a pane keeps under the `top` anchor, and the same `topOf`,
// `windowOf` and `thumbsOf` answer it.
import { aboveRect, cardFoot, composerRect, DOCK_FOOT, type Dock } from './cockpit-dock.js';
import { boxWidth, drawBox, EDGE_ROWS, INSET } from './dialog-box.js';
import { aboveOf } from './dock-above.js';
import { thumbsOf } from './scroll.js';
import { besideOpen, layout, RAIL_WIDTH, RISE_KEEP, type Rect, type Rects } from './layout.js';
import { fitDialog, headRowsOf, modalRows, onRow, regionOf, roomFor, usedRoom, windowed, type ModalHit, type ModalRow } from './dialog-rows.js';
import { box, wipe, type Canvas } from './canvas.js';
import { trayCaret, drawGlass, drawTray, glassHit, glassRegion, trayHit, trayRegion, trayRows as trayRowsOf, type GlassRoom, type TrayRoom } from './glass-box.js';
import { capsuleHit, drawCapsule } from './capsule-box.js';
import type { Menu, Modal, ModalId, View } from './cockpit.js';
import { padEnd, takeCells } from '../paint/lay.js';
import { groundOf, inkOf } from '../theme.js';
import { type Caret, bold, c, unbold } from '../paint/model.js';

const SIDES = 2;
const BORDER = 1;
const BORDERS = BORDER + BORDER;
/** A modal's box plus one column of air each side of its text. */
const MODAL_INSET = BORDERS + BORDERS;

/** One rectangle for drawing and pointer input, held inside the screen even on its lowest rows. */
export const menuRect = (m: Menu, size: { readonly cols: number; readonly rows: number }): Rect => {
  const w = Math.min(size.cols, m.width ?? Math.max(...m.items.map((t) => t.length)) + MODAL_INSET);
  const h = Math.min(size.rows, m.items.length + BORDERS);
  return { x: Math.max(0, Math.min(m.at.x, size.cols - w)), y: Math.max(0, Math.min(m.at.y, size.rows - h)), w, h };
};

/** The context menu, where the pointer opened it. */
export const drawMenu = (canvas: Canvas, m: Menu): void => {
  const rect = menuRect(m, { cols: canvas.cols, rows: canvas.rows });
  const width = rect.w;
  wipe(canvas, rect, groundOf('panelBg'));
  box(canvas, rect, inkOf('accent'));
  for (const [i, item] of m.items.entries()) {
    const row = ` ${takeCells(item, Math.max(0, width - MODAL_INSET))}`;
    const here = i === m.highlighted;
    const text = here ? [{ ...bold(c(inkOf('panelBg'), padEnd(row, width - BORDERS))), surface: groundOf('selectionBg') }] : [unbold(c(inkOf('text'), row))];
    canvas.put(rect.x + BORDER, rect.y + BORDER + i, text, width - BORDERS);
  }
};
type Size = { readonly cols: number; readonly rows: number };

/** The screen's top row — the tab strip, or the mobile header's first row — which a dialog leaves showing. */
const STRIP = 1;

/** Where every dialog may stand: the whole screen under its top row, down to the dock's foot — the composer whole
 *  and the bar (`DOCK_FOOT`, or the composer as it is drawn this frame where the dock is known). A screen with no
 *  dock has no foot to keep. Every row of it is spent: at 80x24 a plan's second task was the row a gap took. */
export type Where = { readonly held: Rect; readonly size: Size; /** The chat's columns where a side pane stands open beside it — the diff or the board, never its folded rail: what a dialog is centred on there. Absent: the whole screen. */ readonly pane?: Pick<Rect, 'x' | 'w'>; /** Where the dock stands, which a glass card stands over whole — flush with the bar's end, its foot on the dock's top (task row 115). Absent: the screen's edge and foot. */ readonly dock?: Rect; /** The top line of the box under the tab strip: the pane's, or the dock's where the dock fills the work area. Absent: no box stands there. */ readonly border?: number; /** Where the card tray stands: on the composer, as tall as it has grown (`glass-box.ts`). Absent: no composer to grow from. */ readonly tray?: TrayRoom };

export const whereOf = (rects: Rects, size: Size, dock: Dock | null): Where => {
  const foot = rects.dock.h <= 0 ? size.rows : dock === null ? rects.dock.y + rects.dock.h - DOCK_FOOT : composerRect(dock, rects.dock).y;
  const top = Math.min(STRIP, Math.max(0, foot - 1));
  const pane = sidePane(rects);
  return { held: { x: 0, y: top, w: size.cols, h: Math.max(0, foot - top) }, size, border: rects.work.y, ...(pane === undefined ? {} : { pane }), ...(rects.dock.h <= 0 ? {} : { dock: rects.dock }), ...(dock === null || rects.dock.h <= 0 ? {} : { tray: trayOn(dock, rects.dock, trayTop(dock, rects, top)) }) };
};

/** How high a card may rise. Under other panes it stays inside its dock's box, which rises with it (`cardRise`), and leaves
 *  the pane its title where it can; with no row to spare it takes the box's top line too, as on the Briefy tab. */
const trayTop = (dock: Dock, rects: Rects, top: number): Pick<TrayRoom, 'top' | 'pane'> =>
  (dock.held === true || rects.work.h <= 0 ? { top, pane: Math.max(top, rects.work.y) } : { top: Math.max(top, rects.work.y), pane: Math.max(top, rects.work.y + RISE_KEEP) });

/** The tray's room on this dock: the composer's columns, and its foot on the row the composer's is on, over the bar. */
const trayOn = (dock: Dock, rect: Rect, up: Pick<TrayRoom, 'top' | 'pane'>): TrayRoom =>
  ({ line: cardFoot(dock, rect), ...up, shown: dock.tray ?? 0, kept: dock.kept === true, ...(dock.leaving === undefined ? {} : { leaving: dock.leaving }) });

/** The tray grown whole for the card on top, in rows, or none: what the tray's glass shrinks from once its card is gone
 *  (`engine/motion.ts trayRows`). */
export const trayFull = (m: Modal | undefined, where: Where): number => (m?.tray === undefined || where.tray === undefined ? 0 : trayRowsOf(m, where.tray));
/** Where the caret of a card's own row is on the screen, or null while none is typed in or its row has not risen yet. */
export const trayCaretIn = (v: View, size: Size): Caret | null => {
  const top = v.modals?.at(-1);
  if (top?.field === undefined) return null;
  const { tray } = whereIn(v, size);
  return tray === undefined ? null : trayCaret(top, tray);
};
export const trayFullIn = (v: View, size: Size): number => trayFull(v.modals?.at(-1), whereIn(v, size));

/** How wide a dialog's rows are laid out: a hundred columns, and never wider than the screen less its box and a
 *  margin each side. One width for every kind; a dialog whose rows need less comes out narrower (`usedRoom`). */
const WIDE = 100;
const MIN_WIDE = 20;
const MARGIN = 2;
export const wideIn = (cols: number): number => Math.max(MIN_WIDE, Math.min(WIDE, cols - MARGIN * SIDES) - INSET * SIDES);

/** The narrowest a box comes out, however little its rows say: a dialog of two short words is still a dialog. */
const LEAST = 40;

/** The chat's columns where a side pane stands open beside it — the diff or the board, never its folded rail. */
const sidePane = (rects: Rects): Pick<Rect, 'x' | 'w'> | undefined => (rects.diff.w > RAIL_WIDTH ? { x: rects.work.x, w: rects.work.w } : undefined);

/** The fewest columns of rows a dialog is laid out to beside a side pane. Under them — a worker's diff open at 120
 *  columns leaves the chat 58 — the settings chips and a picker's rows fold too tight, and the dialog keeps the screen. */
const BESIDE_LEAST = 60;

/** **The columns every dialog is laid out to** (`wideIn` of them): the chat's beside an open side pane, where they hold
 *  `BESIDE_LEAST`, so the box stands inside the chat and never over the board; else the whole screen's. One reading
 *  for the rows built (`dock-modals.ts`), the box drawn, its scroll and the keys and pointer that read its rows (R7). */
const dialogCols = (cols: number, pane: Pick<Rect, 'w'> | undefined): number => (pane !== undefined && wideIn(pane.w) >= BESIDE_LEAST ? pane.w : cols);
export const dialogColsOf = (rects: Rects, cols: number): number => dialogCols(cols, sidePane(rects));

/** Centred on the screen, then held inside `held`: the middle of the screen where it fits, lifted off the
 *  composer where it would reach it. Beside an open side pane the columns are the chat's (`Where.pane`), where the
 *  box fits between them. */
const centred = ({ size, held, pane }: Where, o: { readonly w: number; readonly h: number }): Rect => {
  const w = Math.min(size.cols, o.w);
  const h = Math.min(held.h, o.h);
  const over = pane !== undefined && w <= pane.w ? pane : { x: 0, w: size.cols };
  const x = Math.max(0, over.x + Math.floor((over.w - w) / SIDES));
  const y = Math.max(held.y, Math.min(held.y + held.h - h, Math.floor((size.rows - h) / SIDES)));
  return { x, y, w, h };
};

/** A document scrolls its viewport; pickers and menus move their highlight through the existing window. */
export const modalScrolls = (m: Modal | undefined): boolean => m?.scroll !== undefined || m?.id === 'picker' || m?.id === 'menu' || m?.id === 'command' || m?.id === 'view';

/** Where a dialog lands, and its rows. One owner, because the pointer reads the very rows drawn (M1). */
const modalBox = (modal: Modal, where: Where): { readonly rect: Rect; readonly rows: readonly ModalRow[]; readonly room: number; readonly thumbs: readonly boolean[]; readonly head: number } => {
  const wide = wideIn(dialogCols(where.size.cols, where.pane));
  const m = fitDialog(modal, where.held, wide);
  const room = roomFor(m, where.held, wide);
  const rows = modalRows(m, wide, windowed(m, room));
  // Measured over every row it holds, not the window's: a card scrolled to a wider row must not widen as it goes.
  const needs = (one: Modal): number => usedRoom(modalRows(one, wide, { m: one, from: 0 }), one, wide);
  const used = m.whole === true ? wide : Math.max(Math.min(wide, LEAST), needs(m), ...(modal.alike ?? []).map((one) => needs(fitDialog(one, where.held, wide))));
  return { rect: centred(where, { w: boxWidth(used), h: rows.length + EDGE_ROWS }), rows, room: wide, thumbs: modalScrolls(m) ? thumbsOf(regionOf(m, room)) : [], head: headRowsOf(m, wide).length };
};

const whereIn = (v: View, size: Size): Where => whereOf(layout(size.cols, size.rows, { ...v.geometry, diff: besideOpen(v) }), size, v.dock ?? null);

/** How much content the top dialog holds and how much of it is on screen, on this terminal. Null where no
 *  dialog scrolls. Exported because the **engine** clamps the scroll as it writes it (§8's rule): an unclamped
 *  number is notches of wheel that move nothing, and only the frame knows how tall the dialog came out. */
export const modalRegion = (v: View, size: Size): { readonly total: number; readonly shown: number } | null => {
  const top = v.modals?.at(-1);
  if (top === undefined || !modalScrolls(top)) return null;
  if (top.glass === true) return glassRegion(top, glassRoom(whereIn(v, size)));
  const tray = top.tray === undefined ? undefined : whereIn(v, size).tray;
  if (tray !== undefined) return trayRegion(top, tray);
  const { held, pane } = whereIn(v, size);
  const wide = wideIn(dialogCols(size.cols, pane));
  return { total: top.cells.length, shown: Math.max(0, roomFor(fitDialog(top, held, wide), held, wide)) };
};

/** The fewest rows above the dock a glass card stands in. Under them — the chat's own tab, whose dock fills the pane — it
 *  stands over the conversation instead, its foot on the composer: there it drew as a sliver on the top row (task row 125). */
const GLASS_LEAST = 10;

/** Where a glass card may stand (`glass-box.ts`): the room every dialog has, down to the dock's top, and the column the bar
 *  ends at — over the panes, never over the dock it opened from, and under the top line of the box it covers while
 *  `GLASS_LEAST` rows are left: a longer card scrolls. */
const glassRoom = (where: Where): GlassRoom => {
  const d = where.dock;
  const above = d === undefined ? where.held.h : d.y - where.held.y;
  const h = above >= GLASS_LEAST ? Math.min(where.held.h, above) : where.held.h;
  const y = Math.max(where.held.y, (where.border ?? -1) + 1);
  const under = where.held.y + h - y;
  const held = under >= GLASS_LEAST ? { ...where.held, y, h: under } : { ...where.held, h };
  return { held, left: d?.x ?? where.held.x, right: d === undefined ? where.size.cols : d.x + d.w };
};

/** The dialog, drawn in its box. Says where, so the frame can tell whether the caret it has is under it. */
export const drawModal = (canvas: Canvas, m: Modal, where: Where): Rect => {
  if (m.capsule !== undefined) return drawCapsule(canvas, m, m.capsule, where);
  if (m.glass === true) return drawGlass(canvas, m, glassRoom(where));
  if (m.tray !== undefined && where.tray !== undefined) return drawTray(canvas, m, where.tray);
  const { rect, rows, thumbs, head } = modalBox(m, where);
  drawBox(canvas, rect, { m, rows: rows.map((row) => row.cells), thumbs, head });
  return rect;
};

/** What the pointer is on, in the dialog on top (M1). **The dialog answers for its own parts**, the way a pane
 *  answers for its rect: every region below is read off the very rows `modalBox` laid out, so a press can never
 *  land on something the frame did not draw there — and a press *anywhere inside it* is the dialog's, even where
 *  it means nothing, because a dialog is modal to the pointer as it is to the keyboard. `away` is the press
 *  outside it, which every dialog answers the way it answers Esc. */
/** The dialog on top, and where the pointer is on it. */
export type ModalAt = { readonly id: ModalId | undefined; readonly hit: ModalHit };

/** The `/` menu is the dock's (`dock-above.ts`): its rows are read where the dock drew them, above the
 *  composer, and a press outside them is nobody's — the menu is the composer's own popup, not a dialog over the
 *  panes, so a click elsewhere means what it always meant. */
const menuHit = (v: View, size: Size, x: number, y: number): ModalAt | null => {
  const dock = v.dock;
  const top = v.modals?.at(-1);
  if (dock === undefined || top === undefined) return null;
  const rects = layout(size.cols, size.rows, { ...v.geometry, diff: besideOpen(v) });
  const rect = aboveRect(dock, rects.dock, aboveOf(v));
  // The menu's rows are the last of the block: the toasts stand above them (`aboveRows`).
  const row = y - (rect.y + rect.h - top.cells.length);
  if (x < rect.x || x >= rect.x + rect.w || row < 0 || row >= top.cells.length) return null;
  return { id: top.id, hit: { kind: 'row', index: row, column: Math.max(0, x - rect.x) } };
};

export const modalHit = (v: View, size: Size, x: number, y: number): ModalAt | null => {
  const top = v.modals?.at(-1);
  if (top === undefined) return null;
  if (top.kind === 'menu') return menuHit(v, size, x, y);
  if (top.capsule !== undefined) return { id: top.id, hit: capsuleHit(top, top.capsule, whereIn(v, size), { x, y }) };
  if (top.glass === true) return { id: top.id, hit: glassHit(top, glassRoom(whereIn(v, size)), { x, y }) };
  if (top.tray !== undefined) return trayAt(v, size, top, { x, y });
  return { id: top.id, hit: boxHit(v, size, top, { x, y }) };
};

/** A press on the centred box: a row of it, its border, or `away` outside it. */
const boxHit = (v: View, size: Size, top: Modal, p: { readonly x: number; readonly y: number }): ModalHit => {
  const { rect, rows, room } = modalBox(top, whereIn(v, size));
  if (!within(rect, { col: p.x, row: p.y })) return { kind: 'away' };
  const at = rowAt(rect, rows, p.x, p.y);
  return at === null ? { kind: 'chrome' } : onRow(top, at.row.at, at.column, room);
};

/** A press on the card tray, or none where it is on the composer's own rows (`glass-box.ts trayHit`). Where no composer is
 *  drawn to grow from, the card is the centred box, and so is its press. */
const trayAt = (v: View, size: Size, top: Modal, at: { readonly x: number; readonly y: number }): ModalAt | null => {
  const tray = whereIn(v, size).tray;
  const hit = tray === undefined ? boxHit(v, size, top, at) : trayHit(top, tray, at);
  return hit === null ? null : { id: top.id, hit };
};

/** Whether a cell is inside a rectangle: the pointer on a dialog, the caret under one (`cockpit.ts`). */
export const within = (rect: Rect, at: { readonly col: number; readonly row: number }): boolean => at.col >= rect.x && at.col < rect.x + rect.w && at.row >= rect.y && at.row < rect.y + rect.h;

/** The row a press inside the box is on, and its column from where the row's words begin — null on the border
 *  and its column of air, which are the box's: a press there is inside the dialog and means nothing. */
const rowAt = (rect: Rect, rows: readonly ModalRow[], x: number, y: number): { readonly row: ModalRow; readonly column: number } | null => {
  const line = y - rect.y - 1;
  const row = line < rect.h - EDGE_ROWS ? rows[line] : undefined;
  const column = x - rect.x - INSET;
  return row === undefined || column < 0 || column >= rect.w - INSET * SIDES ? null : { row, column };
};
