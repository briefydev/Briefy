// Shared thin rounded borders for floating panels, cards, and the composer.
// Avoid partial-block corners: their seams depend on the terminal font.
import { groundOf } from '../theme.js';
import { wipe, type Canvas } from './canvas.js';
import type { Rect } from './layout.js';

/** The columns the glass spends each side of the words: its border and two of air. */
export const GLASS_SIDE = 3;

export type Edge = readonly [first: string, run: string, last: string];
/** The lit top edge, and the foot. */
export const RIM: Edge = ['╭', '─', '╮'];
export const FOOT: Edge = ['╰', '─', '╯'];

/** **The frosted glass: a thin rounded line** round the body instead of half-cell edges — the usage card's, and since
 *  the owner's word on 2026-10-14 ("not liking the wide top and bottom thick border of briefy composer") the composer's
 *  and the card tray's too: the lit top line, the quiet sides and foot, on the room's own ground (`clearGlass`).
 *
 *      ╭──────────────╮   the top line, lit
 *      │❯ the words   │   the body; the sides quiet
 *      ╰──────────────╯   the foot, quiet */
export const LINE_SIDE = '│';

/** The rows and columns a glass stands on, cleared to the room's ground, its rim's cells too. A line runs through the
 *  middle of its cells, so a body on a ground of its own stops half a cell inside the rim and shows a band; and a row
 *  painted under the glass, as the line you sent is, would show through it as a stripe. */
export const clearGlass = (canvas: Canvas, at: Rect): void => {
  wipe(canvas, at, groundOf('sidebarBg'));
};

/** The glyph an edge takes at column `i` of a sheet `w` wide: its corners at the ends, its run between. */
export const edgeAt = (edge: Edge, i: number, w: number): string => (i === 0 ? edge[0] : i === w - 1 ? edge[2] : edge[1]);

/** A glass's way open or shut (`engine/motion.ts`): which way it last went, how far along, 0 to 1, and the clock's reading
 *  when it last moved. */
export type Way = { readonly open: boolean; readonly grow: number; readonly at: number };

/** **How far a glass shows**, 0 to 1, eased out both ways: open, the share grown; shut, the share still to shrink. A
 *  quadratic: quick off the mark, the last row landing softly — on rows a cell tall a step nearly every frame (a cubic
 *  spent its last three frames on one row). One easing for `+`'s panel (`capsule-modal.ts`) and the card tray. */
export const extent = (w: Way, o: { readonly open: boolean }): number => {
  const p = w.open === o.open ? w.grow : 1;
  const eased = 1 - (1 - p) ** EASE_POWER;
  return o.open ? eased : 1 - eased;
};
const EASE_POWER = 2;

/** The frames a card takes to rise or to sink: its way on the clock (`engine/motion.ts TRAY_MS`) at the clock's own rate. */
const CARD_FRAMES = 6;

/** **How tall a card stands on its way** between the composer's box and the card whole: even steps, the odd rows spent
 *  first, so no frame moves further than the one before it. An easing curve rounded to rows a cell tall stuttered. */
export const between = (from: number, to: number, w: Way): number => {
  const frame = Math.min(CARD_FRAMES, Math.round(w.grow * CARD_FRAMES));
  const rows = Math.abs(to - from);
  const moved = frame * Math.floor(rows / CARD_FRAMES) + Math.min(frame, rows % CARD_FRAMES);
  return from + Math.sign(to - from) * moved;
};
