// The box every dialog stands in (the owner, 2026-09-25: "the border should be from all 4 sides"). A rounded
// border in the dialog's own ink — the accent on one you opened, the warn ink on one that asks — with the title
// cut into its top edge and a column of air inside it; the rows are `dialog.ts`'s and `dialog-rows.ts`'s, and
// where the box lands is `cockpit-dialog.ts`. The panes' boxes are square (`canvas.ts box`); a dialog's corners
// are round, so what floats never reads as one more pane.
//
// It replaces the reference CLI's grammar of 2026-09-16 — a rule across the top, a quiet rule under the rows and
// no sides — which floated over pane text with nothing to its left or right, so the panes' words ran straight
// into its rows and the owner read it as "still not the best it can be".
import { clipMiddle } from '../paint/lay.js';
import { bold, c, widthOf, type Cell } from '../paint/model.js';
import { inkOf } from '../theme.js';
import { wipe, type Canvas } from './canvas.js';
import { MARK } from './scroll.js';
import { DIALOG_GROUND, titleInk } from './dialog.js';
import type { Rect } from './layout.js';
import type { Modal } from './cockpit.js';

/** The border's column and the column of air inside it, each side: the rows start this far in from the edge. */
export const INSET = 2;
/** The border's own two rows, top and bottom. */
export const EDGE_ROWS = 2;
const SIDES = 2;

const TOP_LEFT = '╭';
const TOP_RIGHT = '╮';
const BOTTOM_LEFT = '╰';
const BOTTOM_RIGHT = '╯';
const ACROSS = '─';
const DOWN = '│';

/** What the top edge spends around a title — `╭─ ` before it, ` ─╮` at the least after it — and around a note
 *  at its right, ` note ─`. */
const TITLE_CHROME = 6;
const NOTE_CHROME = 3;
/** The fewest cells a note is worth drawing in: under that it is noise cut to nothing. */
const NOTE_MIN = 10;

/** The box's width for rows laid out to `room` columns. */
export const boxWidth = (room: number): number => room + INSET * SIDES;

/** Whether the title stands in the top edge of a box this wide. Where it does not, it is bold rows under the
 *  edge instead (`dialog.ts titleRows`) — wrapped, never cut. */
export const titleInEdge = (title: string, width: number): boolean => widthOf(title) + TITLE_CHROME <= width;

/** The top edge: `╭─ model for you ──────── plan.md ─╮`. The title bold in the dialog's ink, a quiet note at the
 *  right where there is room for one (the plan's file, cut in the middle so a path keeps its folder and name). */
const topEdge = (m: Pick<Modal, 'kind' | 'title' | 'note'>, width: number): readonly Cell[] => {
  const ink = titleInk(m.kind);
  if (!titleInEdge(m.title, width)) return [c(ink, `${TOP_LEFT}${ACROSS.repeat(Math.max(0, width - SIDES))}${TOP_RIGHT}`)];
  const spare = width - widthOf(m.title) - TITLE_CHROME;
  const note = m.note ?? '';
  const cut = note === '' || spare - NOTE_CHROME < NOTE_MIN ? '' : clipMiddle(note, spare - NOTE_CHROME);
  const fill = spare + 1 - (cut === '' ? 0 : widthOf(cut) + NOTE_CHROME);
  return [
    c(ink, `${TOP_LEFT}${ACROSS} `),
    bold(c(ink, m.title)),
    c(ink, ` ${ACROSS.repeat(fill)}`),
    ...(cut === '' ? [] : [c(inkOf('overlay1'), ` ${cut} `), c(ink, ACROSS)]),
    c(ink, TOP_RIGHT),
  ];
};

/** The box, drawn: its ground wiped, the edges, and each row one column of air in from the border. Where the
 *  dialog scrolls, its thumb stands **on the right edge**, over the content rows alone — the border is the track,
 *  so the bar costs the rows no column. */
export const drawBox = (canvas: Canvas, rect: Rect, o: { readonly m: Modal; readonly rows: readonly (readonly Cell[])[]; readonly thumbs: readonly boolean[]; readonly head: number }): void => {
  if (rect.w <= 0 || rect.h <= 0) return;
  const ink = titleInk(o.m.kind);
  const right = rect.x + rect.w - 1;
  const inner = Math.max(0, rect.w - INSET * SIDES);
  wipe(canvas, rect, DIALOG_GROUND);
  canvas.put(rect.x, rect.y, topEdge(o.m, rect.w), rect.w);
  for (let i = 0; i < rect.h - EDGE_ROWS; i += 1) {
    const y = rect.y + 1 + i;
    const row = o.rows[i];
    canvas.glyph(rect.x, y, { ink, text: DOWN });
    if (row !== undefined) canvas.put(rect.x + INSET, y, row, inner);
    const thumb = o.thumbs[i - o.head] === true;
    // The mark is the box's own right border drawn heavy, as a pane's is (`scroll.ts MARK`). The thin thumb the markers
    // were simplified to (2026-11-11) is the border's own glyph in the border's own ink: on a dialog it showed nothing.
    canvas.glyph(right, y, { ink, text: thumb ? MARK.whole : DOWN });
  }
  canvas.put(rect.x, rect.y + rect.h - 1, [c(ink, `${BOTTOM_LEFT}${ACROSS.repeat(Math.max(0, rect.w - SIDES))}${BOTTOM_RIGHT}`)], rect.w);
};
