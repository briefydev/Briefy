// A worker pane's close mark: `✕` at the right end of its top border, the way an editor's tab wears one (the owner,
// 2026-11-27: "the pane open should stay put with a close icon like vs code"). A pane no longer gives way to a
// worker that starts (`effects.ts movedOnto`), so it goes when you say so: `^A x` with the keys in it, or a press
// here on any pane. Closing a pane closes a view; its worker runs on, and its row in the crew opens it again.
import type { Canvas } from './canvas.js';
import type { Rect } from './layout.js';
import { c } from '../paint/model.js';
import { GLYPHS } from './parts.js';
import { inkOf } from '../theme.js';

/** ` ✕ `: the mark with a space each side, inside the rule — all three cells answer a press. */
const COLS = 3;
/** The border's corner, which the mark stops short of. */
const CORNER = 1;

type Closable = { readonly closable?: boolean; readonly focused?: boolean };

/** The columns the mark takes from a pane's top border: what its title and its counter leave free for it. */
export const closeCols = (p: Closable): number => (p.closable === true ? COLS : 0);

/** The mark's first column on screen, or null where the pane has none or is too narrow to hold it inside its corners. */
const closeFrom = (p: Closable, rect: Rect): number | null => (p.closable === true && rect.w >= COLS + CORNER + CORNER ? rect.x + rect.w - CORNER - COLS : null);

/** The mark, on the top border: quiet until the pane holds the keys, as its title is. */
export const drawClose = (canvas: Canvas, p: Closable, rect: Rect): void => {
  const from = closeFrom(p, rect);
  if (from !== null) canvas.put(from, rect.y, [c(inkOf(p.focused === true ? 'subtext0' : 'overlay0'), ` ${GLYPHS.cross} `)], COLS);
};

/** Whether a screen cell is a pane's close mark. */
export const closeAt = (p: Closable, rect: Rect, x: number, y: number): boolean => {
  const from = closeFrom(p, rect);
  return from !== null && y === rect.y && x >= from && x < from + COLS;
};
