// `▼ 3 new  ctrl+end` — what arrived under rows you are reading back through (T62 row 2). The dock lays it on the
// composer's rule (`cockpit-dock.ts`); a worker pane kept the same count (`cockpit-tree.ts anchored`) and drew no
// mark, so a worker that went on, or finished, under a pane scrolled back said nothing of it (2026-11-27).
import { KEY } from '../keys.js';
import { c, widthOf, type Cell } from '../paint/model.js';
import { inkOf } from '../theme.js';
import type { Canvas } from './canvas.js';
import type { Rect } from './layout.js';
import { GLYPHS } from './parts.js';

/** The mark's words, or null at the live end and while nothing has arrived: there is nothing to say then. */
export const newBelow = (o: { readonly back?: number | undefined; readonly unseen?: number | undefined }): readonly Cell[] | null => {
  const n = o.unseen ?? 0;
  if (n <= 0 || (o.back ?? 0) <= 0) return null;
  // The rule resumes after a space, so the words read as a mark laid on it and not as part of it.
  return [c(inkOf('accent'), `${GLYPHS.below} ${String(n)} new`), c(inkOf('overlay0'), `  ${KEY.liveEnd} `)];
};

/** The border's corner, and the column after it where a pane's words on its border start (its title, on the top one). */
const CORNER = 1;
const BORDERS = CORNER + CORNER;

/** A pane's own mark, **on its bottom border and never on a row of it**: a mark that took a row would move every row
 *  being read the moment the worker went on. Briefy's own rows only — a worker's terminal scrolls itself — and the
 *  key only where the pane holds the keys, since `ctrl+end` goes to the live end of the region that does. */
export const drawNew = (canvas: Canvas, p: { readonly vendor?: boolean; readonly focused?: boolean; readonly back?: number; readonly unseen?: number }, rect: Rect): void => {
  const mark = p.vendor === true || rect.h <= BORDERS ? null : newBelow(p);
  const [count] = mark ?? [];
  if (mark === null || count === undefined) return;
  const room = rect.w - BORDERS;
  if (room >= widthOf(count.text)) canvas.put(rect.x + CORNER, rect.y + rect.h - 1, p.focused === true ? mark : [count, c(inkOf('overlay0'), ' ')], room);
};
