// The multi-click clock (1.38), on an injected clock rather than a sleep: what makes a second press a double is
// a number, and a number is exactly reproducible.
import { describe, expect, it } from 'vitest';
import { clickClock } from './clicks.js';

const CELL = { row: 3, column: 10 };
const NEAR = { row: 3, column: 11 };

/** What a run of presses counts as, each at the millisecond it names. */
const counts = (presses: readonly (readonly [number, { readonly row: number; readonly column: number }])[]): readonly number[] => {
  let clock = 0;
  const clicks = clickClock(() => clock);
  return presses.map(([ms, where]) => {
    clock = ms;
    return clicks.count(where);
  });
};

describe('how many clicks a press is', () => {
  it('counts one, two, three — and a fourth starts again', () => {
    expect(counts([[0, CELL], [80, CELL], [160, CELL], [240, CELL]])).toEqual([1, 2, 3, 1]);
  });

  it('starts again when the presses are far enough apart', () => {
    // Clicking the same word twice a second apart is an ordinary thing to do and must not select it — which is
    // why this is not `DOUBLE_MS`, the thousand-millisecond window `^C ^C` and `Esc Esc` are confirmed in.
    expect(counts([[0, CELL], [1000, CELL]])).toEqual([1, 1]);
  });

  it('starts again when the pointer moved, however quickly', () => {
    expect(counts([[0, CELL], [20, NEAR], [40, NEAR]])).toEqual([1, 1, 2]);
  });

  it('is one for the first press whenever the clock happens to start', () => {
    expect(counts([[999_999, CELL]])).toEqual([1]);
  });
});
