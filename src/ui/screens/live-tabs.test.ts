// An agent asking you in its own CLI marks its tab as a card's home does (task row 80): the board's `answer` row for it,
// so a strip scrolled past the tab says so on its arrow. An agent at rest on its prompt is the board's to list.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../../core/events.js';
import { frameInput, stamper } from '../../evals/frame-fixture.js';
import { newTab, openingCockpit, showIn, type Cockpit } from '../cockpit-tree.js';
import { emptyTree, reduceTree } from '../tree.js';
import { boardOf } from './board-model.js';
import { tabsOf } from './live-tabs.js';
import type { FrameInput } from './frame.js';

const ev = stamper(1_000);
const opened = (taskId: string, detail: string): readonly Stamped[] => [
  ev({ type: 'task.created', taskId, brief: `agent ${taskId}`, compiled: null }),
  ev({ type: 'task.started', taskId, workerId: `w${taskId}`, adapter: 'codex', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, room: true }),
  ev({ type: 'task.alert', taskId, kind: 'room', detail }),
];
const tabsFor = (tasks: readonly string[], o: { readonly at?: number; readonly front?: boolean } = {}): Cockpit => {
  const c = tasks.reduce((was, task) => ({ ...showIn(newTab(was, { label: `⬢ #${task}` }), task), front: true }), openingCockpit);
  return { ...c, at: o.at ?? 0, front: o.front ?? true };
};
const frame = (cockpit: Cockpit): FrameInput => {
  const f = frameInput();
  const tree = [...opened('141', 'needs you · Allow an edit?'), ...opened('142', 'idle · done'), ...opened('143', 'working · editing')].reduce(reduceTree, emptyTree());
  return { ...f, live: { ...f.live, tree }, ui: { ...f.ui, cockpit } };
};
const strip = (f: FrameInput) => tabsOf(f, boardOf(f, { focused: false }), { foot: true }).tabs.slice(1).map((t) => [t.label, t.asks === true]);

describe('the tab of an agent asking you', () => {
  it('wears the mark and the warn ink, and the others do not', () => {
    expect(strip(frame(tabsFor(['141', '142', '143'])))).toEqual([['⬢ #141 ●', true], ['⬢ #142', false], ['⬢ #143', false]]);
  });

  it('wears none while it is the tab in front: you are looking at what it asks', () => {
    expect(strip(frame(tabsFor(['141', '142'], { at: 0, front: false })))[0]).toEqual(['⬢ #141', false]);
  });
});

// Task row 105: a goal picked from the Briefy tab opened a tab of its own, and the strip read `3` beside `⬢ #2`, `✳ #3`.
describe('a tab nobody named', () => {
  it('wears the title of what its panes show, and its ordinal while they show nothing', () => {
    const named = { ...tabsFor(['141', '142']), at: 1 };
    // A goal's id as it is written everywhere: `g1`, never `#g1` (the repeat walk, 2026-11-28).
    expect(strip(frame(showIn(named, 'g1'))).at(-1)?.[0]).toBe('g1');
    expect(strip(frame(newTab(named))).at(-1)?.[0]).toBe('3');
  });
});
