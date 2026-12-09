// ← and → slide the diff's code while the diff has the keys (2026-09-25) — only while a line in view is cut; every
// other time the arrows are the draft's, as they always were.
import { describe, expect, it } from 'vitest';
import { keyContext } from '../evals/kit.js';
import { routeKey, NO_KEYS, type KeyContext } from './keymap.js';
import { diffKey } from './keymap-diff.js';
import { DIFF_PANE, DOCK_PANE, emptyCockpit, focusPane, openingCockpit, tabOf, type Cockpit } from './cockpit-tree.js';
import { UI } from '../core/budgets.js';
import type { Room } from './screens/scroll.js';

const STEP = UI.wheelLines * UI.slideCols;
const CUT: Room = { total: 40, shown: 20, wide: 30 };
const onDiff = focusPane(emptyCockpit, DIFF_PANE);

const press = (key: Partial<KeyContext['key']>, o: { readonly cockpit?: Cockpit; readonly room?: Room } = {}): KeyContext => {
  const base = keyContext();
  return keyContext({ key: { ...NO_KEYS, ...key }, panes: { [DIFF_PANE]: o.room ?? CUT }, ui: { ...base.ui, cockpit: o.cockpit ?? onDiff } });
};
const leftAfter = (c: KeyContext): number | undefined => {
  const cmd = diffKey(c)?.[0];
  return cmd?.type === 'patch' && cmd.patch.cockpit !== undefined ? (tabOf(cmd.patch.cockpit).panes[DIFF_PANE]?.left ?? 0) : undefined;
};

describe('the arrows while the diff has the keys', () => {
  it('slide the code a notch of the wheel a press, held between the first column and the widest line’s end', () => {
    expect(leftAfter(press({ rightArrow: true }))).toBe(STEP);
    expect(leftAfter(press({ leftArrow: true }))).toBe(0);
    const far = { ...onDiff, tabs: onDiff.tabs.map((t) => ({ ...t, panes: { ...t.panes, [DIFF_PANE]: { subject: null, back: 0, left: 28 } } })) };
    expect(leftAfter(press({ rightArrow: true }, { cockpit: far }))).toBe(30);
    expect(leftAfter(press({ leftArrow: true }, { cockpit: far }))).toBe(28 - STEP);
  });

  it('are the draft’s where nothing in view is cut, so a wide screen never meets this', () => {
    expect(diffKey(press({ rightArrow: true }, { room: { total: 40, shown: 20 } }))).toBeNull();
    expect(routeKey(press({ leftArrow: true }, { room: { total: 40, shown: 20 } })).some((c) => c.type === 'edit')).toBe(true);
  });

  it('are the draft’s when another region has the keys, on the Briefy tab, and with a modifier held', () => {
    expect(diffKey(press({ rightArrow: true }, { cockpit: focusPane(emptyCockpit, DOCK_PANE) }))).toBeNull();
    expect(diffKey(press({ rightArrow: true }, { cockpit: openingCockpit }))).toBeNull();
    expect(diffKey(press({ rightArrow: true, shift: true }))).toBeNull();
    expect(diffKey(press({ leftArrow: true, meta: true }))).toBeNull();
    expect(diffKey(press({ upArrow: true }))).toBeNull();
  });

  it('reach the diff through the router like any key', () => {
    expect(routeKey(press({ rightArrow: true }))).toEqual(diffKey(press({ rightArrow: true })));
  });
});
