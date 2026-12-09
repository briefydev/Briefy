// The diff's code slid sideways (the owner, 2026-09-25: "scroll horizontally only if something is growing
// horizontally … on smaller mac screens or linux"). A line longer than the pane was cut at its edge, and the rest
// of it could not be read short of dragging the pane wider. Now the code slides — **only the code**: the file
// rows, the `path:line` heads, the indent and the `+` `−` gutter stay put, so which file and which way a line went
// never slide out of sight.
//
// **Only where something is cut.** How far the code can slide is how far the widest line *in view* runs past the
// field. Where everything in view fits that is 0 and nothing slides, so a wide screen never meets any of this.
// The slide is held inside it both where it is written (`slidDiff`) and where it is drawn (here): a scroll down to
// shorter lines brings their code back into view rather than a pane of blank rows, and a scroll back up finds the
// long line slid where it was left.
//
// **Where it stands** is a thumb on the pane's bottom border — `━` over the `─` it runs along — drawn only while
// something is cut: the sideways twin of the bar down the inside edge, which is likewise absent when nothing
// overflows (`scroll.ts`).
import { inkOf } from '../theme.js';
import type { Canvas } from './canvas.js';
import { paneRoom } from './cockpit-panes.js';
import type { DiffDoc } from './diff.js';
import type { Rect } from './layout.js';
import { topOf } from './scroll.js';

/** How far the code is slid, and how far the widest line in view runs past the field — 0 when nothing does. */
export type Slide = { readonly left: number; readonly wide: number };

/** The slide as the pane in `rect` draws it: `wide` read off the rows in the window the pane shows — through the
 *  same `paneRoom` and `topOf` the pane is windowed by (R7) — and `left` held inside it. */
export const slideIn = (doc: DiffDoc, at: { readonly back: number; readonly left: number }, rect: Rect): Slide => {
  const shown = paneRoom({ id: 'diff', lines: doc.lines }, rect);
  const top = topOf({ total: doc.lines.length, shown, back: at.back, anchor: 'top' });
  const wide = doc.over(top, top + shown);
  return { left: Math.max(0, Math.min(at.left, wide)), wide };
};

/** The bottom border's cells a thumb may not take: the corner at each end, the `»` and a cell of rule before it. */
const TRACK_CHROME = 4;
/** A thumb of one cell reads as a flaw in the rule rather than as a thumb. */
const MIN_THUMB = 2;
const THUMB = '━';

/** The thumb along the bottom border: its length the share of the widest line the field shows, its place how far
 *  the code is slid. In the accent while the pane has the keys, as the border is, and a step brighter than the
 *  border when it has not. Nothing where nothing is cut, or where the border has no room for it. */
export const drawSlide = (canvas: Canvas, rect: Rect, s: Slide & { readonly code: number; readonly focused: boolean }): void => {
  const track = rect.w - TRACK_CHROME;
  if (s.wide <= 0 || track < MIN_THUMB) return;
  const length = Math.min(track, Math.max(MIN_THUMB, Math.round((track * s.code) / (s.code + s.wide))));
  const from = rect.x + 1 + Math.round(((track - length) * s.left) / s.wide);
  const mark = { ink: s.focused ? inkOf('accent') : inkOf('overlay1'), text: THUMB };
  for (let x = from; x < from + length; x += 1) canvas.glyph(x, rect.y + rect.h - 1, mark);
};
