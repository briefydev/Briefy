// A split dragged to where the pointer is, and the diff pane sent to a row (slice #2): both write through the
// clamps their key-driven twins already use — `^A r`'s ratio bounds, and `clampBack` — so a drag can never put a
// border where a chord could not, and a jump can never scroll past what the pane holds.
import { describe, expect, it } from 'vitest';
import { DIFF_PANE, DOCK_PANE, emptyCockpit, focusPane, newTab, openingCockpit, resize, shownBack, split, splitAt, tabOf, treeKept, treeToKeep } from './cockpit-tree.js';

const one = split(emptyCockpit, 'beside');
const ratio = (c: typeof one): number | null => {
  const t = tabOf(c).tree;
  return 'at' in t ? t.at : null;
};

describe('splitAt', () => {
  it('sets the split on the path to where the pointer is, held inside the same bounds `^A r` keeps', () => {
    expect(ratio(splitAt(one, [], 0.2))).toBeCloseTo(0.2);
    expect(ratio(splitAt(one, [], 0.02))).toBe(0.1);
    expect(ratio(splitAt(one, [], 0.98))).toBe(0.9);
    expect(ratio(resize(splitAt(one, [], 0.9), 'l'))).toBe(0.9);
  });

  it('a path that leads to a pane, or past the tree, moves nothing', () => {
    expect(splitAt(one, ['a'], 0.3)).toEqual(one);
    expect(splitAt(one, ['b', 'a'], 0.3)).toEqual(one);
  });
});

describe('shownBack', () => {
  const room = { total: 100, shown: 20 };
  it('scrolls the diff pane to the row, clamped to what it can show', () => {
    expect(tabOf(shownBack(one, DIFF_PANE, 50, room)).panes[DIFF_PANE]?.back).toBe(50);
    expect(tabOf(shownBack(one, DIFF_PANE, 500, room)).panes[DIFF_PANE]?.back).toBe(80);
    expect(tabOf(shownBack(one, DIFF_PANE, -3, room)).panes[DIFF_PANE]?.back).toBe(0);
  });
});

describe('the first tab’s tree, kept and brought back (T20)', () => {
  const two = split(emptyCockpit, 'beside');

  it('keeps a split tree and nothing for a lone pane', () => {
    expect(treeToKeep(emptyCockpit)).toBeNull();
    expect(treeToKeep(splitAt(two, [], 0.3))).toEqual({ dir: 'beside', at: 0.3, a: { pane: 'p1' }, b: { pane: 'p2' } });
  });

  it('gives the first tab the kept splits back, every pane empty at the live end, and leaves the keys where they are', () => {
    const kept = { dir: 'under' as const, at: 0.7, a: { pane: 'p1' }, b: { dir: 'beside' as const, at: 0.02, a: { pane: 'p2' }, b: { pane: 'p3' } } };
    const c = treeKept(emptyCockpit, kept);
    const t = tabOf(c);
    // Shares come back inside the bounds a drag keeps: 0.02 is a pane dragged shut, and it opens at a tenth.
    expect(t.tree).toEqual({ ...kept, b: { ...kept.b, at: 0.1 } });
    expect(Object.keys(t.panes).sort()).toEqual(['p1', 'p2', 'p3']);
    expect(t.panes['p3']).toEqual({ subject: null, back: 0 });
    // The keys stay in the dock, where they open (T62 row 1): a layout coming back is not a reason to move
    // them. They land on the first pane only where the pane they were in is not in the kept tree.
    expect(t.focused).toBe(DOCK_PANE);
    expect(tabOf(treeKept(focusPane(emptyCockpit, 'p1'), kept)).focused).toBe('p1');
    expect(t.zoomed).toBeNull();
    // A lone pane, or nothing kept, leaves the cockpit as it is.
    expect(treeKept(two, { pane: 'x' })).toBe(two);
    expect(treeKept(two, undefined)).toBe(two);
  });

  it('opens a kept layout its own tab where the client opens with none, and the Briefy tab keeps the screen (2026-10-04)', () => {
    const kept = { dir: 'beside' as const, at: 0.4, a: { pane: 'p1' }, b: { pane: 'p2' } };
    const c = treeKept(openingCockpit, kept);
    expect(c).toMatchObject({ front: true, at: 0 });
    expect(c.tabs.map((t) => t.tree)).toEqual([kept]);
    expect(treeKept(openingCockpit, undefined).tabs).toEqual([]);
  });

  it('keeps the first tab that is nobody’s: a task’s tab split to watch it is not the layout a restart opens on', () => {
    const task = split(newTab(openingCockpit, { label: '#57' }), 'beside');
    expect(treeToKeep(task)).toBeNull();
    expect(treeToKeep(split(newTab(task), 'under'))).toEqual({ dir: 'under', at: 0.5, a: { pane: 'p3' }, b: { pane: 'p4' } });
  });
});
