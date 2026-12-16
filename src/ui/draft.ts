// The draft, as the rows it is actually drawn on (1.37). The composer used to split the draft on `\n` and then
// **cut** each line at the box edge, so text typed past the width could be neither seen nor reached and the
// caret could sit in a cell nobody could read. A draft soft-wraps now: one logical line becomes as many visual
// rows as it needs, and this module is the one place that says where the breaks fall — the draw, the caret and
// the click all read it, so the three can never disagree about which character is where (R7).
//
// **It breaks after the row's last space, and on the cell only for a word wider than the row** (the owner,
// 2026-12-16: a long pasted line broke in the middle of its words). Ink's text (wrap-ansi, `hard`, no trim) and
// Codex's text area do the same. The space stays at the end of the row it ends, inside the width, so a caret after
// it is the next row's head and index ↔ (row, cell) is still one map read both ways. A space with no cell left
// on its row begins the next one rather than be drawn past the edge.
//
// This is not the transcript's wrap (`markdown.ts`): that one word-wraps *spans* of prose, measures in code
// units rather than cells, and cannot say where in the text a row begins — which is the only thing the composer
// needs from a wrap.
import { eachCell, graphemes } from '../core/width.js';
import { widthOf } from './paint/model.js';

/** One visual row of the draft: what is drawn on it, and the index in the draft its first character has. */
export type DraftRow = { readonly text: string; readonly at: number };

/** Where an index is: the row it is drawn on and how many cells into that row it sits. */
export type Place = { readonly row: number; readonly cell: number };

/** A draft nobody has given a width to: a row is a whole line, which is what every caller outside the composer
 *  means and what the composer itself did before this item. */
export const NO_WRAP = Number.POSITIVE_INFINITY;

/** How far into a line a cell is, stopping on a grapheme boundary. A cell inside a glyph of two cells or more belongs
 *  to that glyph, so a press on its right half puts the caret before it and never inside it; a cell past the end of
 *  the line is the end of the line. Walked by grapheme, the way the rows are cut and `takeCells` walks one (R7). */
const indexAtCell = (line: string, cell: number): number => {
  if (cell <= 0) return 0;
  let used = 0;
  let index = 0;
  for (const glyph of graphemes(line)) {
    if (cell < used + widthOf(glyph)) return index;
    used += widthOf(glyph);
    index += glyph.length;
  }
  return line.length;
};

/** Where a row of a line starts, and the line's cells before it. */
type Cut = { readonly at: number; readonly spent: number };

/** One logical line as the rows it takes. A line **exactly** as wide as the field gets an empty row after it,
 *  because the caret at its end has to land somewhere that is drawn — one column past the last cell is the
 *  dock's own border, and a caret there is the defect, not the fix. That is also where a terminal puts it.
 *
 *  **Each character is measured once** (row 41). A row is cut while what is left of the line is at least the field
 *  wide, and what was left used to be measured again before every cut: a pasted line of 32,000 characters cost the
 *  square of its rows, half a second a key. One walk finds where every row would start — before the first
 *  character the row has no room for, and after a glyph wider than the whole field, which takes a row of its own
 *  rather than leave a draft no rows at all — and what is left from each is the line's total less what came before. */
const chunks = (line: string, cols: number): string[] => {
  // No width, or none to speak of: a row is the line, as it always was.
  if (!(cols > 0) || cols === NO_WRAP) return [line];
  const cuts: Cut[] = [{ at: 0, spent: 0 }];
  let start = 0;
  let used = 0;
  let total = 0;
  let at = 0;
  /** Just after the row's last space: where a word that does not fit moves down from. */
  let soft: Cut = cuts[0] ?? { at: 0, spent: 0 };
  const cut = (index: number, spent: number): void => {
    cuts.push({ at: index, spent });
    start = index;
    used = total - spent;
  };
  eachCell(line, (char, cells) => {
    if (used + cells > cols && at > start && char !== ' ' && soft.at > start) cut(soft.at, soft.spent);
    if (used + cells > cols && at > start) cut(at, total);
    total += cells;
    used += cells;
    at += char.length;
    if (used > cols) cut(at, total);
    if (char === ' ') soft = { at, spent: total };
  });
  if (start < line.length) cuts.push({ at: line.length, spent: total });
  const rows: string[] = [];
  for (const [i, from] of cuts.entries()) {
    if (total - from.spent < cols) {
      rows.push(line.slice(from.at));
      break;
    }
    rows.push(line.slice(from.at, cuts[i + 1]?.at));
  }
  return rows;
};

/** The draft wrapped to `cols` cells a row, in order, each row knowing where it starts. Always at least one
 *  row, so an empty draft still has a place for the caret. */
const wrapped = (text: string, cols: number): readonly DraftRow[] => {
  const out: DraftRow[] = [];
  let at = 0;
  for (const line of text.split('\n')) {
    for (const part of chunks(line, cols)) {
      out.push({ text: part, at });
      at += part.length;
    }
    at += 1;
  }
  return out;
};

/** The wraps last asked for, newest first (row 41). One key asks for the same draft at the same width a dozen times
 *  — the dock's height and rise, the draw, the caret, a press, `↑` and `↓` — and with a paste in the draft each ask
 *  was a walk of all of it. Rows are never written to, so the same question is handed the same rows. Two, because
 *  the `+` box's line is drawn over the composer's draft, and one would trade the two back and forth all frame. */
const KEPT = 2;
let kept: readonly { readonly text: string; readonly cols: number; readonly rows: readonly DraftRow[] }[] = [];

export const wrapDraft = (text: string, cols: number): readonly DraftRow[] => {
  const hit = kept.find((k) => k.text === text && k.cols === cols);
  if (hit !== undefined) return hit.rows;
  const rows = wrapped(text, cols);
  kept = [{ text, cols, rows }, ...kept.slice(0, KEPT - 1)];
  return rows;
};

/** Where an index is drawn: the **last** row that starts at or before it, which is what puts the caret at the
 *  head of the next row rather than one column past the end of a full one. */
export const placeOf = (rows: readonly DraftRow[], index: number): Place => {
  const row = Math.max(0, rows.findLastIndex((r) => r.at <= index));
  const on = rows[row];
  return on === undefined ? { row: 0, cell: 0 } : { row, cell: widthOf(on.text.slice(0, Math.max(0, index - on.at))) };
};

/** The index at a cell of a row: a row past the last is the last one, and a cell past a row's end is that row's
 *  end — a caret cannot sit where there is no character. A row a word moved down from ends in its space, and its end
 *  is the next row's head, drawn there: past such a row is before that space, so ↓ onto a short row stays on it. A
 *  row cut on the cell keeps its end as the next row's head, as it always did. */
export const indexOfCell = (rows: readonly DraftRow[], row: number, cell: number): number => {
  const r = Math.max(0, Math.min(rows.length - 1, row));
  const on = rows[r];
  if (on === undefined) return 0;
  const index = on.at + indexAtCell(on.text, cell);
  return index === rows[r + 1]?.at && on.text.endsWith(' ') ? index - 1 : index;
};

/** A stretch of one row's text, and whether it is inside the selection. A row is at most three of them: what is
 *  before the range, what is in it, what is after. */
export type DraftRun = { readonly text: string; readonly on: boolean };

/** One row split into selected and unselected runs (1.38). Here rather than in the drawing code because the
 *  draw, the caret and the click agree today only because one module says where the breaks fall, and a second
 *  opinion about runs is how that stops being true (R7).
 *
 *  **No run can split a two-cell glyph**, and not by checking: a run boundary is a text index, the wrap already
 *  breaks on character boundaries, and `indexOfCell` never returns an index inside a character — so there is no
 *  arithmetic here that could put one in the middle of a glyph. */
export const runsOf = (row: DraftRow, range: { readonly from: number; readonly to: number } | null): readonly DraftRun[] => {
  const end = row.at + row.text.length;
  if (range === null || range.to <= row.at || range.from >= end) return [{ text: row.text, on: false }];
  const from = Math.max(range.from - row.at, 0);
  const to = Math.min(range.to - row.at, row.text.length);
  const cut = [{ text: row.text.slice(0, from), on: false }, { text: row.text.slice(from, to), on: true }, { text: row.text.slice(to), on: false }];
  return cut.filter((r) => r.text !== '');
};

/** The first row of the window a box of `h` rows shows. It ends on the last row — a draft you are adding to
 *  shows what you are adding — **unless the caret is above that**, and then it starts on the caret's own row.
 *  There is no third case: the caret can never be below a window that ends on the last row, so a window chosen
 *  this way always contains it, which is the whole of "the caret is never in a cell that is not drawn". */
export const topRow = (o: { readonly total: number; readonly h: number; readonly caret: number | null }): number => {
  const last = Math.max(0, o.total - Math.max(1, o.h));
  return o.caret === null ? last : Math.max(0, Math.min(last, o.caret));
};
