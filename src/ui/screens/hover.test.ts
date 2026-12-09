// The pointer's reach (2026-09-05): the run under the pointer is the whole hit, and the hand is promised only
// where a click answers. Counts and kinds, no colours — the paint of the lit rows is frame.ts's business.
import { describe, expect, it } from 'vitest';
import type { RowHit } from '../paint/model.js';
import { clickable, hitRun } from './hover.js';

const SPAN = { from: 0, to: 36 };
const task = (id: string): { readonly hit: RowHit } => ({ hit: { kind: 'task', id, span: SPAN } });
const NONE = { hit: null };
/** A rail: #12's two rows, a gutter, then #16's two rows. */
const ROWS = [task('12'), task('12'), NONE, task('16'), task('16')];

describe('the run under the pointer', () => {
  it('covers every contiguous row of the hit, from either row of it', () => {
    expect(hitRun(ROWS, { row: 0, column: 3 })).toMatchObject({ from: 0, to: 1 });
    expect(hitRun(ROWS, { row: 4, column: 3 })).toMatchObject({ from: 3, to: 4 });
  });

  it('is nothing over a gutter, past the span, or off the rows', () => {
    expect(hitRun(ROWS, { row: 2, column: 3 })).toBeNull();
    expect(hitRun(ROWS, { row: 0, column: 40 })).toBeNull();
    expect(hitRun(ROWS, { row: 9, column: 3 })).toBeNull();
  });

  it('does not glue two entries or two regions together', () => {
    // Adjacent rows, same id, different span: another region's row is not this entry's.
    const other: { readonly hit: RowHit } = { hit: { kind: 'task', id: '12', span: { from: 40, to: 76 } } };
    expect(hitRun([task('12'), other], { row: 0, column: 3 })).toMatchObject({ from: 0, to: 0 });
    // Adjacent entries with no gutter still split on the id.
    expect(hitRun([task('12'), task('16')], { row: 0, column: 3 })).toMatchObject({ from: 0, to: 0 });
  });
});

describe('the hand', () => {
  it('is promised over what answers a click, and nowhere else', () => {
    expect(clickable(ROWS, { row: 1, column: 3 })).toBe(true);
    expect(clickable(ROWS, { row: 2, column: 3 })).toBe(false);
    expect(clickable(ROWS, null)).toBe(false);
    // A group row receives drags, not clicks: no hand.
    const group: { readonly hit: RowHit } = { hit: { kind: 'group', group: 'working' } };
    expect(clickable([group], { row: 0, column: 3 })).toBe(false);
  });
});
