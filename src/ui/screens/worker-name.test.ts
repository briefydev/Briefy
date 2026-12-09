// Task row 66: your name for a worker, where the cockpit draws one — its sidebar row (in the place of the repo every
// row repeated), its tab (in the number's place, the mark kept) and its pane title (beside the number).
import { describe, expect, it } from 'vitest';
import { wideFrame } from '../../evals/frame-fixture.js';
import { emptyTree, reduceTree, type Tree } from '../tree.js';
import type { Stamped } from '../../core/events.js';
import { newTab, selectedIn } from '../cockpit-tree.js';
import { cockpitFrom } from './cockpit-live.js';
import { sidebarRows } from './cockpit-sidebar.js';
import { landingAside, namedLabel, namedTask, paneTitle } from './worker-name.js';

const at = 1_757_000_000_000;
const FILED: Stamped = { type: 'task.created', taskId: '7', brief: '', compiled: null, seq: 0, at, repo: '' };
const STARTED: Stamped = { type: 'task.started', taskId: '7', workerId: 'w-7', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 1, at, repo: '' };
const named = (name: string): Tree => [FILED, STARTED, { type: 'task.renamed', taskId: '7', name, seq: 2, at: at + 1, repo: '' } satisfies Stamped].reduce(reduceTree, emptyTree());

describe('a worker’s name on the cockpit', () => {
  it('stands in a named tab’s number, its mark kept, and leaves every other label alone', () => {
    const tree = named('eth-check');
    expect([namedLabel(tree, '⬢ #7'), namedLabel(tree, '#7'), namedLabel(tree, '#…'), namedLabel(tree, '⬢ #8')]).toEqual(['⬢ eth-check', 'eth-check', '#…', '⬢ #8']);
    expect([paneTitle(tree, '7'), paneTitle(tree, '8')]).toEqual(['#7 · eth-check', '#8']);
    expect([namedTask(tree, '7'), namedTask(named(''), '7')]).toEqual([{ name: 'eth-check' }, {}]);
  });

  // 2026-10-29: a review row's name Briefy wrote ("Review #3085 · Close what the goal judge found unmet…") drew whole as
  // its tab and its pane title, an id in it, the pane's second line saying it again. The pane's line says what it is.
  it('takes no name Briefy wrote for yours: a review’s tab and pane say its number, as any unnamed task’s do', () => {
    const tree = ([
      { type: 'task.created', taskId: '3085', brief: 'Close what the goal judge found unmet in the board pane', compiled: null, seq: 1, at, repo: '' },
      { type: 'task.created', taskId: '3087', brief: 'You are reviewing a change, not fixing it.', compiled: null, reviewOf: '3085', seq: 2, at, repo: '' },
      { type: 'task.renamed', taskId: '3087', name: 'Review #3085 · Close what the goal judge found unmet…', seq: 3, at, repo: '' },
    ] satisfies Stamped[]).reduce(reduceTree, emptyTree());
    expect([namedLabel(tree, '⬢ #3087'), paneTitle(tree, '3087'), namedTask(tree, '3087')]).toEqual(['⬢ #3087', '#3087', {}]);
  });

  it('is drawn on the row, the tab and the pane title; a worker with none draws as it always did', () => {
    const f = wideFrame();
    const frame = (tree: Tree): ReturnType<typeof cockpitFrom> => cockpitFrom({ ...f, ui: { ...f.ui, selected: '7', cockpit: selectedIn(newTab(f.ui.cockpit, { label: '⬢ #7' }), '7') }, live: { ...f.live, repo: 'p_new', tree } });
    const v = frame(named('eth-check'));
    expect(v.sidebar.workers.map((w) => [w.name, w.repo, w.tab])).toEqual([['eth-check', 'p_new', '7']]);
    expect(sidebarRows(v.sidebar, { x: 0, y: 0, w: 30, h: 20 }).map((r) => r.cells.map((c) => c.text).join('')).join('\n')).toContain('eth-check · 7');
    expect(v.tabs.tabs.map((t) => t.label)).toContain('⬢ eth-check');
    expect(v.panes.map((p) => p.title)).toContain('#7 · eth-check');
    // The narrow shape's header says what you are on the way the pane title does.
    expect(v.header?.[0]?.mid).toBe('#7 · eth-check');
    const plain = frame(named(''));
    expect(plain.sidebar.workers.map((w) => w.name)).toEqual([undefined]);
    expect(plain.tabs.tabs.map((t) => t.label)).toContain('⬢ #7');
    expect(plain.panes.map((p) => p.title)).toContain('#7');
    expect(plain.header?.[0]?.mid).toBe('#7');
  });
});

// Task row 123: a task's branch and the branch it lands on, as the daemon said them, on its pane and its diff.
describe('where a task’s work goes, on the cockpit', () => {
  const landing: Stamped = { type: 'task.landing', taskId: '7', branch: 'feat/basic-todo-app', landsOn: 'main', seq: 2, at: at + 1, repo: '' };
  const tree = [FILED, STARTED, landing].reduce(reduceTree, emptyTree());

  it('is the pane’s aside — whole, then the landing alone — and nothing for a task that has not said it', () => {
    expect(landingAside(tree, '7')).toEqual({ aside: ['feat/basic-todo-app → main', '→ main'] });
    expect([landingAside(tree, '8'), landingAside(tree, null), landingAside(named('x'), '7')]).toEqual([{}, {}, {}]);
  });

  it('is drawn on the task’s pane', () => {
    const f = wideFrame();
    const v = cockpitFrom({ ...f, ui: { ...f.ui, selected: '7', cockpit: selectedIn(newTab(f.ui.cockpit, { label: '⬢ #7' }), '7') }, live: { ...f.live, repo: 'V_Test', tree } });
    expect(v.panes.find((p) => p.title === '#7')?.aside).toEqual(['feat/basic-todo-app → main', '→ main']);
  });
});
