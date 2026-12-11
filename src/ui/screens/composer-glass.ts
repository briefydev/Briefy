// **The composer on glass** (the owner, 2026-10-13: "the composer style looks good but the structure should be same").
// The same rows as ever — the rule over the line, the line, the rule under it, the bar — in the thin rounded line the usage
// card is made of (`glass.ts RIM`): the rule over the line is the glass's lit top line, the line sits between two thin
// sides in the dock's air columns, and the rule under it is the glass's foot. Thin since the owner's word on 2026-10-14
// ("not liking the wide top and bottom thick border"): the half-cell edges read as two thick bands. No fill of its own
// since 2026-12-11: a line runs through the middle of its row, so a ground under the whole box stood half a row above
// the top line and below the foot on a room painted darker (the owner: "growing extra from top"). No row and no column
// moves, so a press lands where it always did (`composerShape`, E35).
//
//     ╭────────────────────────────────────────╮   the lit top line (the shell's pink on a `!` line)
//     │❯ Ask briefy or describe a task         │   the line, on the room's ground
//     ╰────────────────────────────────────────╯   its foot
//       ▸▸ full-auto  delete · dev                             ✳ opus-5-5
import { c, type Ink } from '../paint/model.js';
import type { Canvas } from './canvas.js';
import { LINE_SIDE, FOOT, RIM, type Edge } from './glass.js';
import type { Rect } from './layout.js';

/** One of the glass's edges, `w` cells from `x`: its corners at the ends, its run between. */
/** An edge's two corners, the cells its run does not take. */
const CORNERS = 2;

const edge = (canvas: Canvas, at: { readonly x: number; readonly y: number; readonly w: number }, e: Edge, ink: Ink): void => {
  const run = at.w <= CORNERS ? e.slice(0, at.w).join('') : `${e[0]}${e[1].repeat(at.w - CORNERS)}${e[2]}`;
  canvas.put(at.x, at.y, [c(ink, run)], at.w);
};

/** The glass around the draft, on the room's own ground: its lit top line on the row over it, a thin side beside each of
 *  its rows, its foot under it. A `!` line draws the whole outline in the shell's ink, as it turned both rules (task row 85): a line that runs as
 *  you on this machine is never one you can mistake. `box` is the composer's own width, the dock's two air columns
 *  included — the sides stand in them. */
export const drawGlass = (canvas: Canvas, at: { readonly box: Rect; readonly draft: Rect; readonly lit: Ink; readonly foot: Ink }): void => {
  const { box, draft } = at;
  edge(canvas, { x: box.x, y: box.y, w: box.w }, RIM, at.lit);
  for (let y = draft.y; y < draft.y + draft.h; y += 1) {
    canvas.put(box.x, y, [c(at.foot, LINE_SIDE)], 1);
    canvas.put(box.x + box.w - 1, y, [c(at.foot, LINE_SIDE)], 1);
  }
  edge(canvas, { x: box.x, y: draft.y + draft.h, w: box.w }, FOOT, at.foot);
};
