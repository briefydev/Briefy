// One SGR report → a press, a release, a wheel notch with its direction, or a move (the row under the pointer).
import { describe, expect, it } from 'vitest';
import { hitTest, mouseEnabled, parseMouse } from './mouse.js';
import type { RowHit } from './paint/model.js';
import { keyContext } from '../evals/kit.js';
import { routeKey } from './keymap.js';

describe('parseMouse', () => {
  // F-e35 ledger: src/evals/e35/run.ts CASES, M8/§11l step 8 (ed486cc7f, 2026-08-27).
  // Move these three original names/bytes here: identical parse predicates replace duplicate judge execution.
  // Destination: src/ui/mouse.test.ts / parseMouse / "$name"; geometry-dependent reports live in mouse-hits.
  it.each([
    { name: 'the wheel is consumed, not typed', input: '[<64;77;4M', want: { kind: 'wheel', button: 0, wheelUp: true, sideways: false, shift: false, column: 76, row: 3 } },
    { name: 'an X10 report is not understood', input: '[M !!', want: null },
    { name: 'a key is not a mouse report', input: 'a', want: null },
  ])('$name', ({ input, want }) => {
    expect(parseMouse(input)).toEqual(want);
  });
  // Same source/citation: keep the opt-out and unhandled-input negative twin together, with its exact report.
  // Destination is the exact original name below; no environment mutation or terminal/account is needed.
  it('BRIEFY_NO_MOUSE=1 opts out; an unhandled report would type', () => {
    expect(mouseEnabled({ BRIEFY_NO_MOUSE: '1' })).toBe(false);
    expect(mouseEnabled({})).toBe(true);
    const input = '\u001b[<0;76;2M';
    expect(routeKey(keyContext({ input }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: input } });
  });
  it('reads a press, a release, the wheel either way, and a move', () => {
    expect(parseMouse('[<0;1;1M')).toEqual({ kind: 'down', button: 0, wheelUp: true, sideways: false, shift: false, column: 0, row: 0 });
    expect(parseMouse('[<0;1;1m')).toEqual({ kind: 'up', button: 0, wheelUp: true, sideways: false, shift: false, column: 0, row: 0 });
    expect(parseMouse('[<64;10;5M')).toEqual({ kind: 'wheel', button: 0, wheelUp: true, sideways: false, shift: false, column: 9, row: 4 });
    expect(parseMouse('[<65;10;5M')).toEqual({ kind: 'wheel', button: 1, wheelUp: false, sideways: false, shift: false, column: 9, row: 4 });
    expect(parseMouse('[<35;5;3M')).toEqual({ kind: 'move', button: 3, wheelUp: false, sideways: false, shift: false, column: 4, row: 2 });
    expect(parseMouse('not a report')).toBeNull();
  });
  it('reads the other axis as a wheel report that is sideways — 66 left, 67 right — never as up or down', () => {
    expect(parseMouse('[<66;10;5M')).toMatchObject({ kind: 'wheel', sideways: true });
    expect(parseMouse('[<67;10;5M')).toMatchObject({ kind: 'wheel', sideways: true });
    // A modifier on the vertical wheel (shift: 68, 69) is still vertical.
    expect(parseMouse('[<68;10;5M')).toMatchObject({ kind: 'wheel', wheelUp: true, sideways: false, shift: true });
    expect(parseMouse('[<69;10;5M')).toMatchObject({ kind: 'wheel', wheelUp: false, sideways: false, shift: true });
  });
});

describe('hitTest', () => {
  const RAIL: RowHit = { kind: 'task', id: 'repo:/r/p-map', span: { from: 0, to: 36 } };
  const WHOLE: RowHit = { kind: 'task', id: '12' };
  const at = (column: number, row: number): Parameters<typeof hitTest>[0]['at'] => ({ kind: 'down', button: 0, wheelUp: false, sideways: false, shift: false, column, row });

  it('answers inside a hit\'s span and nowhere else on the row', () => {
    const hits = [null, RAIL];
    expect(hitTest({ hits, left: 1, at: at(6, 1) })).toEqual({ kind: 'row', taskId: 'repo:/r/p-map' });
    // Column 60 is the conversation beside the rail: the same row, and not the rail's to answer.
    expect(hitTest({ hits, left: 1, at: at(60, 1) })).toBeNull();
  });

  it('lets a hit with no span answer the whole row, and reads the column past the gutter', () => {
    expect(hitTest({ hits: [WHOLE], left: 1, at: at(60, 0) })).toEqual({ kind: 'row', taskId: '12' });
    // The gutter is not the rows' first column: a press in it is outside every span.
    expect(hitTest({ hits: [RAIL], left: 1, at: at(0, 0) })).toBeNull();
  });
});
