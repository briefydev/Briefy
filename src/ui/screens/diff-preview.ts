// The Changes tab's preview of the file picked in its list (`diff.ts drawChanges`), on the rows its lines take. A long
// changed line wraps there (the owner, 2026-11-28: "wrap lines there"; `edit-diff.ts diffLineRows`), so the preview is
// counted in rows, never lines: where it is scrolled to, how much of it there is and how far it slides are all read off
// one index of where each line's rows begin, laid out once a file and a width (split out of `diff.ts` at its cap, R6).
import { row, type Row } from '../paint/model.js';
import type { ReviewHunk } from '../review.js';
import { diffLineRowCount, diffLineRows, langOf, overOf, parseDiffLine, type DiffLine } from './edit-diff.js';
import { clampBack } from './scroll.js';
import { sameFields } from '../../core/json.js';

/** A line of the file's hunks, and the row of the preview it begins on. */
type Placed = { readonly hunk: ReviewHunk; readonly line: DiffLine; readonly at: number };
type Index = { readonly lines: readonly Placed[]; readonly starts: readonly number[]; readonly total: number };
let keptIndex: { readonly mine: readonly ReviewHunk[]; readonly width: number; readonly index: Index } | null = null;

/** Every line of the file's hunks with the row it begins on, kept while the same hunks and width ask: the room, the
 *  window and the thumb each ask on every frame. */
const indexOf = (mine: readonly ReviewHunk[], width: number): Index => {
  if (keptIndex !== null && keptIndex.mine === mine && keptIndex.width === width) return keptIndex.index;
  const lines: Placed[] = [];
  let at = 0;
  for (const hunk of mine) {
    for (const raw of hunk.lines) {
      const line = parseDiffLine(raw);
      lines.push({ hunk, line, at });
      at += diffLineRowCount(line, width);
    }
  }
  const index = { lines, starts: lines.map((l) => l.at), total: at };
  keptIndex = { mine, width, index };
  return index;
};

/** The last of `starts` (rising) at or before `row`, found by halving, 0 where none is: the line a preview's row falls
 *  in, and the block a whole diff's window opens in (`diff.ts walkOf`) — a change of thousands of lines is scrolled a
 *  notch at a time. */
export const startAt = (starts: readonly number[], row: number): number => {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? 0) <= row) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
};

/** The lines in a window of `room` rows from row `top`, and how far its context runs past the field. */
type Shown = { readonly lines: readonly Placed[]; readonly skip: number; readonly wide: number };
type Asked = { readonly top: number; readonly room: number; readonly width: number };
let keptShown: { readonly index: Index; readonly asked: Asked; readonly shown: Shown } | null = null;
const laidShown = (index: Index, o: Asked): Shown => {
  const top = clampBack(o.top, { total: index.total, shown: o.room });
  const first = startAt(index.starts, top);
  let end = first;
  while (end < index.lines.length && (index.lines[end]?.at ?? 0) < top + o.room) end += 1;
  const lines = index.lines.slice(first, end);
  return { lines, skip: top - (index.lines[first]?.at ?? 0), wide: lines.reduce((max, l) => Math.max(max, overOf(l.line, o.width)), 0) };
};
const shownOf = (index: Index, o: Asked): Shown => {
  if (keptShown?.index === index && sameFields(keptShown.asked, { top: o.top, room: o.room, width: o.width })) return keptShown.shown;
  const shown = laidShown(index, o);
  keptShown = { index, asked: { top: o.top, room: o.room, width: o.width }, shown };
  return shown;
};

/** How many rows the preview has at `width`, and how far its window slides there. */
export const previewRoom = (mine: readonly ReviewHunk[], o: { readonly top: number; readonly room: number; readonly width: number }): { readonly total: number; readonly wide: number } => {
  const index = indexOf(mine, o.width);
  return { total: index.total, wide: shownOf(index, o).wide };
};

const SURFACE = { '+': 'diff-add', '-': 'diff-del', ' ': 'none' } as const;

/** The window's rows: each line on its rows, its own ground under every one of them, its context slid `left`. */
export const previewRows = (mine: readonly ReviewHunk[], o: { readonly top: number; readonly room: number; readonly width: number; readonly left: number }): readonly Row[] => {
  const shown = shownOf(indexOf(mine, o.width), o);
  const left = Math.max(0, Math.min(o.left, shown.wide));
  const rows = shown.lines.flatMap(({ hunk, line }) => diffLineRows(line, { lang: langOf(hunk.file), to: o.width, look: 'changes', from: left }).map((cells) => row(SURFACE[line.sign], cells)));
  return rows.slice(shown.skip, shown.skip + o.room);
};
