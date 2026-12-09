// A worker with a tab of its own is shown on that tab (the owner, 2026-10-01: "both 1 and #N show the same room"):
// picking it while another tab is in front goes there, rather than copying it into the tab in front.
import { describe, expect, it } from 'vitest';
import { closeTaskTabs } from './tab-strip.js';
import { emptyCockpit, newTab, openingCockpit, selectedIn, tabOf, workerOfTab } from './cockpit-tree.js';
import { keyContext } from '../evals/kit.js';
import { patchedUi } from './ui-patch.js';

describe('a worker that has its own tab', () => {
  it('is shown on its own tab, not copied into the one in front', () => {
    const roomed = selectedIn(newTab(emptyCockpit, { label: '#111' }), '111');
    const back = { ...roomed, at: 0 };
    const picked = selectedIn(back, '111');
    expect(picked.at).toBe(1);
    expect(workerOfTab({ ...picked, at: 0 })).toBeNull();
    expect(tabOf(picked).label).toBe('#111');
  });

  it('a worker with no tab of its own still opens in the tab in front', () => {
    const picked = selectedIn(emptyCockpit, '42');
    expect(picked.at).toBe(0);
    expect(workerOfTab(picked)).toBe('42');
  });

  // The repeat walk, 2026-11-28: `/diff g1` on the Briefy tab took the open `/report 3` reading tab for the goal's.
  it('never puts a subject into a reading tab: it opens a tab of its own', () => {
    const read = newTab({ ...emptyCockpit, tabs: [] }, { label: '/report 3' });
    const reading = { ...read, front: true, tabs: read.tabs.map((t) => ({ ...t, panes: Object.fromEntries(Object.entries(t.panes).map(([id, p]) => [id, { ...p, reading: true as const }])) })) };
    const picked = selectedIn(reading, 'g1');
    expect([picked.front, picked.at, workerOfTab(picked), tabOf(picked).label]).toEqual([false, 1, 'g1', undefined]);
    expect(picked.tabs[0]).toEqual(reading.tabs[0]);
  });

  // Walk 6: `/diff g1` opened the goal's tab with the chat folded, though a goal runs no worker to give the screen to.
  it('arrives at a worker’s tab with the chat folded, and at a goal’s with it open, whatever the fold was', () => {
    const arrive = (subject: string, from: { readonly dockCollapsed: boolean }): boolean => patchedUi({ ...keyContext().ui, cockpit: { ...openingCockpit, ...from } }, { selected: subject }).cockpit.dockCollapsed;
    const [open, folded] = [{ dockCollapsed: false }, { dockCollapsed: true }];
    expect([arrive('5', open), arrive('5', folded), arrive('g1', open), arrive('g1', folded)]).toEqual([true, true, false, false]);
  });

  it('the Briefy tab is on no worker', () => {
    expect(workerOfTab({ ...emptyCockpit, front: true })).toBeNull();
  });
});

// The owner, 2026-10-05: an agent removed from the crew left its tab on the strip, a terminal of nothing.
describe('a task that left the crew', () => {
  it('takes every tab that shows only it, and leaves you on what stands', () => {
    const two = selectedIn(newTab(selectedIn(newTab({ ...emptyCockpit, tabs: [], front: true }), '141')), '145');
    expect(two.tabs).toHaveLength(2);
    const left = closeTaskTabs(two, '145');
    expect([left.tabs.length, left.front, workerOfTab(left)]).toEqual([1, false, '141']);
    const none = closeTaskTabs(left, '141');
    expect([none.tabs.length, none.front]).toEqual([0, true]);
    expect(closeTaskTabs(left, '999')).toBe(left);
  });
});
