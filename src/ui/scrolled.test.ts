// Which regions a write scrolled (`scrolled.ts`): what lights a scroll mark, and what must not.
import { describe, expect, it } from 'vitest';
import { anchorPanes, DOCK_PANE, emptyCockpit, scrolledIn, selectedIn } from './cockpit-tree.js';
import { scrolledRegions } from './scrolled.js';

const ROOM = { total: 100, shown: 10 };
const AT = { width: 26, repos: 0, workers: 0, dock: 10, diff: null };
const state = (cockpit = emptyCockpit, over: Partial<typeof AT> = {}, selected: string | null = null) => ({ cockpit, cockpitAt: { ...AT, ...over }, selected });

describe('the regions a write scrolled', () => {
  it('is the pane the wheel or a key moved, the dock the first time too', () => {
    const back = scrolledIn(emptyCockpit, DOCK_PANE, 3, ROOM);
    expect(scrolledRegions(state(), state(back))).toEqual([DOCK_PANE]);
    expect(scrolledRegions(state(back), state(scrolledIn(back, DOCK_PANE, -3, ROOM)))).toEqual([DOCK_PANE]);
    expect(scrolledRegions(state(back), state(back))).toEqual([]);
  });

  it('is not a pane held in place while rows arrive under it', () => {
    const back = scrolledIn(emptyCockpit, DOCK_PANE, 3, ROOM);
    const held = anchorPanes(back, { [DOCK_PANE]: 0 }, { [DOCK_PANE]: 5 }, { [DOCK_PANE]: { total: 105, shown: 10 } });
    expect(held).not.toBe(back);
    expect(scrolledRegions(state(back), state(held))).toEqual([]);
  });

  it('is a sidebar half by its name, and never the sidebar’s width or the dock’s height', () => {
    expect(scrolledRegions(state(), state(emptyCockpit, { workers: 4 }))).toEqual(['workers']);
    expect(scrolledRegions(state(), state(emptyCockpit, { repos: 2, workers: 4 }))).toEqual(['repos', 'workers']);
    expect(scrolledRegions(state(), state(emptyCockpit, { width: 40, dock: 20 }))).toEqual([]);
  });

  it('is nothing when another task was selected: that is another picture, not a scroll of this one', () => {
    const back = scrolledIn(emptyCockpit, DOCK_PANE, 3, ROOM);
    expect(scrolledRegions(state(emptyCockpit, {}, '1'), state(selectedIn(back, '2'), {}, '2'))).toEqual([]);
  });
});
