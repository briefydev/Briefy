// The scroll mark's own arithmetic (the owner, 2026-11-11): where it stands on a border, in half rows, and when it
// is lit at all.
import { describe, expect, it } from 'vitest';
import { GLOW, glowKey, glowsIn, litOf, marksOf } from './scroll.js';

describe('the mark on a border', () => {
  const view = { total: 30, shown: 10 };

  it('is nothing where the region fits', () => {
    expect(marksOf({ total: 10, shown: 10, back: 0 })).toEqual([]);
    expect(marksOf({ total: 3, shown: 10, back: 0 })).toEqual([]);
  });

  it('stands at the foot of a region at its live end and at the head of one read all the way back, in half rows', () => {
    // Seven half rows of twenty: three whole rows and a half, the half on the side the window came from.
    expect(marksOf({ ...view, back: 0 })).toEqual([null, null, null, null, null, null, 'lower', 'whole', 'whole', 'whole']);
    expect(marksOf({ ...view, back: 20 })).toEqual(['whole', 'whole', 'whole', 'upper', null, null, null, null, null, null]);
  });

  it('moves half a row where the old thumb waited for a whole one', () => {
    const at = (back: number): string => marksOf({ ...view, back }).map((m) => (m === null ? '.' : m[0])).join('');
    expect(at(0)).not.toBe(at(1));
    expect(new Set(Array.from({ length: 21 }, (_, back) => at(back))).size).toBeGreaterThan(10);
  });

  it('is never shorter than one whole row, and a document counts from its top', () => {
    const long = marksOf({ total: 10_000, shown: 10, back: 0 });
    expect(long.filter((m) => m !== null)).toEqual(['whole']);
    expect(marksOf({ ...view, back: 0, anchor: 'top' })[0]).toBe('whole');
  });
});

describe('when a mark is lit', () => {
  it('is bright just after a scroll, a step down as it fades, quiet where the region is left away, and gone where it opened', () => {
    expect(litOf({ glow: GLOW.frames, away: false })).toBe('lit');
    expect(litOf({ glow: GLOW.fade, away: false })).toBe('dim');
    expect(litOf({ glow: 1, away: false })).toBe('rest');
    expect(litOf({ glow: undefined, away: true })).toBe('rest');
    expect(litOf({ glow: 0, away: true })).toBe('rest');
    expect(litOf({ glow: undefined, away: false })).toBeNull();
    expect(litOf({ glow: 0, away: false })).toBeNull();
  });

  it('reads the lit regions out of the flash map and nothing else in it', () => {
    expect(glowsIn({ [glowKey('dock')]: { left: 7 }, 'pane:60': { left: 2 }, '60': { left: 4 } })).toEqual({ glow: { dock: 7 } });
    expect(glowsIn({ '60': { left: 4 } })).toEqual({});
    expect(glowsIn(undefined)).toEqual({});
  });
});
