// The Briefy tab (the owner, 2026-09-24): the strip's first chip, never closed, holding no worker. Its work area is
// the conversation, whole; the board stands beside it where there is room. Every worker tab means what it meant.
import { describe, expect, it } from 'vitest';
import { bindPending, BOARD_PANE, BRIEFY_TAB, closePane, closePending, diffOpen, DOCK_PANE, dockFills, emptyCockpit, focusPane, gotoTab, newTab, nextRegion, openingCockpit, panesIn, pinnedNext, resize, selectedIn, selectTab, showIn, sizedOf, split, stepTab, swapDir, tabOf, treeToKeep, zoom, type Cockpit } from './cockpit-tree.js';
import { DOCK_DEFAULT } from './screens/cockpit-dock.js';
import { DEFAULT_WIDTH } from './screens/layout.js';

const WORK = { x: 0, y: 0, w: 100, h: 30 };
const onFront = (c: Cockpit): Cockpit => ({ ...c, front: true });
const ui = (cockpit: Cockpit, o: { readonly pin?: 'auto' | 'on' | 'off'; readonly selected?: string | null } = {}) => ({ cockpitAt: { width: DEFAULT_WIDTH, diff: null }, cockpit, diffPin: o.pin ?? 'auto', selected: o.selected ?? null });

describe('the Briefy tab, as state', () => {
  it('is where a client opens, with no worker tab (2026-10-04), and the model’s own empty value keeps the first in front', () => {
    expect(openingCockpit.front).toBe(true);
    expect(openingCockpit.tabs).toEqual([]);
    expect(emptyCockpit.front).toBe(false);
    expect(tabOf(openingCockpit).id).toBe(BRIEFY_TAB);
    expect(tabOf(emptyCockpit).id).toBe(emptyCockpit.tabs[0]?.id);
  });

  it('keeps its own keys: the board taking them leaves every worker tab where it was', () => {
    const c = focusPane(onFront(emptyCockpit), BOARD_PANE);
    expect(tabOf(c).focused).toBe(BOARD_PANE);
    expect(c.tabs).toEqual(emptyCockpit.tabs);
    expect(tabOf({ ...c, front: false }).focused).toBe(DOCK_PANE);
  });

  it('is `^A 0`, and `^A 1..9` are the worker tabs as ever', () => {
    const two = newTab(emptyCockpit);
    expect(gotoTab(two, 0).front).toBe(true);
    expect(gotoTab(onFront(two), 1)).toMatchObject({ front: false, at: 0 });
    expect(gotoTab(onFront(two), 2)).toMatchObject({ front: false, at: 1 });
    // A tab that is not there moves nothing — not even off the Briefy tab.
    expect(gotoTab(onFront(two), 3)).toEqual(onFront(two));
  });

  it('is the first stop of `^A n` and `^A p`, round the strip both ways', () => {
    const two = onFront(newTab(emptyCockpit));
    const one = stepTab(two, 1);
    expect(one).toMatchObject({ front: false, at: 0 });
    expect(stepTab(stepTab(one, 1), 1).front).toBe(true);
    expect(stepTab(two, -1)).toMatchObject({ front: false, at: 1 });
  });

  it('is picked on the strip by its own id, and a worker chip leaves it', () => {
    const two = newTab(emptyCockpit);
    expect(selectTab(two, BRIEFY_TAB).front).toBe(true);
    expect(selectTab(onFront(two), two.tabs[0]?.id ?? '')).toMatchObject({ front: false, at: 0 });
    expect(newTab(openingCockpit).front).toBe(false);
  });

  it('never shows a worker: one picked from anywhere opens on the worker tab you were last on, or on a new one', () => {
    const shown = showIn(openingCockpit, '84');
    expect(shown.front).toBe(false);
    expect(shown.tabs).toHaveLength(1);
    expect(tabOf(shown).panes[panesIn(tabOf(shown).tree)[0] ?? '']?.subject).toBe('84');
    expect(showIn(onFront(shown), '85').tabs).toHaveLength(1);
    expect(selectedIn(openingCockpit, '84').front).toBe(false);
    // Letting the selection go is not a reason to leave.
    expect(showIn(openingCockpit, null)).toEqual(openingCockpit);
    // Nor a reason to empty a worker's tab (the third walk: a tab `1` reading "no worker on this pane").
    expect(showIn(shown, null)).toBe(shown);
  });

  it('is where you land when the last worker tab goes — closed, or a filed task refused (2026-10-04)', () => {
    const one = selectedIn(openingCockpit, '84');
    expect(closePane(focusPane(one, panesIn(tabOf(one).tree)[0] ?? ''))).toMatchObject({ tabs: [], front: true });
    expect(closePending(newTab(openingCockpit, { pending: true }))).toMatchObject({ tabs: [], front: true });
    // A refusal with another tab open lands on it, as it always did.
    const two = newTab(newTab(openingCockpit), { pending: true });
    expect(closePending(two)).toMatchObject({ tabs: [two.tabs[0]], at: 0, front: false });
    // Two filed together: each answer finds its own tab, in either order; with none named, all that wait go.
    const waiting = newTab(two, { pending: true }), last = waiting.tabs[2]?.id ?? '';
    expect(bindPending(waiting, last, '9').tabs.map((t) => t.label)).toEqual([undefined, '#…', '#9']);
    expect([closePending(waiting, last).tabs.length, closePending(waiting).tabs.length]).toEqual([2, 1]);
  });

  // A press on a pane's `✕` (`pane-close.ts`, 2026-11-27): that pane goes, whichever holds the keys.
  it('closes the pane a press names, leaves the keys where they were, and closes the tab with its last pane', () => {
    const halved = split(selectedIn(openingCockpit, '84'), 'beside');
    const [first = '', second = ''] = panesIn(tabOf(halved).tree);
    expect(tabOf(halved).focused).toBe(second);
    const closed = closePane(halved, first);
    expect(panesIn(tabOf(closed).tree)).toEqual([second]);
    expect(Object.keys(tabOf(closed).panes)).not.toContain(first);
    expect(tabOf(closed).focused).toBe(second);
    expect(closePane(halved, 'no such pane')).toBe(halved);
    expect(closePane(closed, second)).toMatchObject({ tabs: [], front: true });
  });

  it('holds no panes: the chords that shape them change nothing there', () => {
    const c = openingCockpit;
    expect(split(c, 'beside')).toBe(c);
    expect(split(c, 'under')).toBe(c);
    expect(closePane(c)).toBe(c);
    expect(zoom(c)).toBe(c);
    expect(resize(c, 'l')).toBe(c);
    expect(swapDir(c, 'l', WORK)).toBe(c);
  });

  it('is the conversation, whole, however the dock was dragged or folded on a worker tab', () => {
    expect(dockFills(openingCockpit, DOCK_DEFAULT + 5)).toBe(true);
    expect(dockFills({ ...openingCockpit, dockCollapsed: true }, DOCK_DEFAULT)).toBe(true);
  });

  it('walks Tab from the conversation to the board and back, and to no pane', () => {
    const board = nextRegion(openingCockpit, { diff: true });
    expect(board).toBe(BOARD_PANE);
    expect(nextRegion(focusPane(openingCockpit, board), { diff: true })).toBe(DOCK_PANE);
    expect(nextRegion(openingCockpit, { diff: false })).toBe(DOCK_PANE);
  });

  it('keeps the layout a restart opens on the first worker tab’s, from wherever it is asked', () => {
    const halved = split(emptyCockpit, 'beside');
    expect(treeToKeep(onFront(halved))).toEqual(treeToKeep(halved));
  });
});

describe('the board beside it, open or folded', () => {
  it('stands open by itself where it fits, whatever is selected', () => {
    expect(diffOpen('auto', null, true, true)).toBe(true);
    expect(diffOpen('auto', null, true, false)).toBe(false);
    // A worker tab reads the selection, as ever — whatever the board would do at this width.
    expect(diffOpen('auto', null, false, true)).toBe(false);
  });

  it('fits where the conversation keeps sixty columns and the board thirty-four, laid out by `layout` itself', () => {
    expect(sizedOf(ui(openingCockpit), 160)).toMatchObject({ diff: true, rail: false });
    // Folded, the rail and its `«` stay: there is always something to unfold on the Briefy tab.
    expect(sizedOf(ui(openingCockpit), 100)).toMatchObject({ diff: false, rail: true });
    // …and a worker tab at the same width is as it was: no selection, no diff, no rail.
    expect(sizedOf(ui(emptyCockpit), 100)).toMatchObject({ diff: false, rail: false });
  });

  it('folds and unfolds with the same pin as the diff, and a pin held open holds it however narrow', () => {
    expect(pinnedNext('auto', null, true, true)).toBe('off');
    expect(pinnedNext('off', null, true, true)).toBe('auto');
    expect(pinnedNext('auto', null, true, false)).toBe('on');
    expect(sizedOf(ui(openingCockpit, { pin: 'on' }), 100)).toMatchObject({ diff: true });
    expect(sizedOf(ui(openingCockpit, { pin: 'off' }), 160)).toMatchObject({ diff: false, rail: true });
  });
});
