// The pointer's reach (the owner's reference, 2026-09-05): what the mouse is over decides what lights up and
// what the pointer itself looks like. A rail entry is two rows sharing one hit, so "under the pointer" is the
// whole contiguous run of rows wearing that hit — a light that lifted half an entry looked broken — and the run
// is what the highlight (`frame.ts`) and the pointer's shape (`engine/paint.ts`) both read, so the two can
// never disagree about what is under the hand.
import { inSpan, type RowHit } from '../paint/model.js';

/** The one field the walk reads: what a row stands for, if anything. */
type Hittable = { readonly hit: RowHit | null };

/** A hit's identity, span and all: two rows wearing the same key are one thing under the pointer, and the same
 *  id in another region (another span) is not. */
const keyOf = (h: RowHit): string => `${h.kind === 'picture' ? `p·${h.png}` : nameOf(h)}·${String(h.span?.from)}·${String(h.span?.to)}`;

/** What a hit is, before its span: the kind's letter and the thing it names — a picture by its bytes, in `keyOf`. */
const nameOf = (h: Exclude<RowHit, { readonly kind: 'picture' }>): string => {
  switch (h.kind) {
    case 'group':
      return `g·${h.group}`;
    case 'file':
      return `f·${h.file}`;
    case 'fold':
      return `d·${h.file}`;
    case 'copy':
      return `y·${h.text}`;
    case 'task':
      return `t·${h.id}`;
    case 'call':
      return `c·${h.id}`;
    case 'board':
      return `b·${h.key}`;
    case 'board-details':
      return `i·${h.key}`;
    case 'board-lane':
      return `l·${h.section}`;
  }
};

/** The contiguous run of rows sharing the hit under `at`, or null where the pointer is over nothing. */
export const hitRun = (rows: readonly Hittable[], at: { readonly row: number; readonly column: number }): { readonly from: number; readonly to: number; readonly hit: RowHit } | null => {
  const under = rows[at.row]?.hit ?? null;
  if (under === null || !inSpan(under, at.column)) return null;
  const key = keyOf(under);
  const same = (i: number): boolean => {
    const h = rows[i]?.hit ?? null;
    return h !== null && keyOf(h) === key;
  };
  let from = at.row;
  let to = at.row;
  while (from > 0 && same(from - 1)) from -= 1;
  while (to + 1 < rows.length && same(to + 1)) to += 1;
  return { from, to, hit: under };
};

/** Whether a click here would land on something — what the hand pointer promises. Kind `task` is every row that
 *  answers a press: a task, a repo, the add stop. A `group` row only receives drags, so it earns no hand. */
export const clickable = (rows: readonly Hittable[], at: { readonly row: number; readonly column: number } | null): boolean => {
  if (at === null) return false;
  const run = hitRun(rows, at);
  return run !== null && run.hit.kind === 'task';
};
