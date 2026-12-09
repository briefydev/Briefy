// The Briefy tab in the frame (the owner, 2026-09-24): its chip first on the strip, counting what waits on you while
// another tab has the screen; the conversation whole beside the board where both fit; the diff where it always was.
import { describe, expect, it } from 'vitest';
import { frameInput, stamper } from '../../evals/frame-fixture.js';
import { BOARD_PANE, focusPane, newTab, openingCockpit } from '../cockpit-tree.js';
import { emptyTree, reduceTree } from '../tree.js';
import { cockpitFrom } from './cockpit-live.js';
import type { FrameInput } from './frame.js';

const WIDE = 160;
const NARROW = 100;
const ev = stamper(1);
/** Two tasks that wait on you — one finished, one failed — and one still running. */
const TREE = [
  ev({ type: 'task.created', taskId: '83', brief: 'a react app', compiled: null }),
  ev({ type: 'task.started', taskId: '83', workerId: 'w83', adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false }),
  ev({ type: 'task.done', taskId: '83', summary: 'ok', confidence: 1, workerId: 'w83' }),
  ev({ type: 'task.created', taskId: '77', brief: 'a vite app', compiled: null }),
  ev({ type: 'task.started', taskId: '77', workerId: 'w77', adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false }),
  ev({ type: 'task.failed', taskId: '77', message: 'no hello' }),
  ev({ type: 'task.created', taskId: '84', brief: 'valtio', compiled: null }),
  ev({ type: 'task.started', taskId: '84', workerId: 'w84', adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false }),
].reduce(reduceTree, emptyTree());

const frame = (o: { readonly columns?: number; readonly front?: boolean; readonly selected?: string | null; readonly board?: boolean; readonly folded?: boolean } = {}): FrameInput => {
  const f = frameInput();
  const opened = o.board === true ? focusPane(openingCockpit, BOARD_PANE) : openingCockpit;
  // Off the Briefy tab is on a worker tab, and a client opens with none: one is opened, as a worker picked would.
  const cockpit = { ...(o.front === false ? newTab(opened) : opened), dockCollapsed: o.folded === true };
  return { ...f, size: { ...f.size, columns: o.columns ?? WIDE }, live: { ...f.live, tree: TREE }, ui: { ...f.ui, cockpit, selected: o.selected ?? null } };
};

describe('the Briefy tab, in the frame', () => {
  it('is the strip’s first chip, lit while it has the screen, and alone there until a worker tab opens (2026-10-04)', () => {
    const tabs = cockpitFrom(frame()).tabs.tabs;
    expect(tabs.map((t) => [t.label, t.active === true])).toEqual([['briefy', true]]);
  });

  it('counts what waits on you while another tab has the screen — the board’s own count', () => {
    const tabs = cockpitFrom(frame({ front: false })).tabs.tabs;
    expect(tabs.map((t) => [t.label, t.active === true])).toEqual([['briefy · 2', false], ['1', true]]);
  });

  it('stands the board where a worker tab has the diff, and never the diff beside the conversation', () => {
    const v = cockpitFrom(frame({ selected: '84' }));
    expect(v.board?.rows.map((r) => r.key)).toEqual(['83', '77', '84']);
    expect(v.board?.tab).toBe('board');
    const worker = cockpitFrom(frame({ front: false, selected: '84' }));
    expect(worker.board).toMatchObject({ subject: { opens: '84' }, tab: 'changes' });
  });

  it('folds the board to its rail where the conversation could not keep its width, and keeps the rail', () => {
    const v = cockpitFrom(frame({ columns: NARROW }));
    expect(v.board).toBeUndefined();
    expect(v.geometry?.rail).toBe(true);
  });

  it('draws the board with the accent once it has the keys', () => {
    expect(cockpitFrom(frame({ board: true })).board?.focused).toBe(true);
    expect(cockpitFrom(frame()).board?.focused).toBe(false);
  });

  it('keeps the conversation whole there, however the dock was folded on a worker tab', () => {
    expect(cockpitFrom(frame({ folded: true })).dock?.collapsed).toBeUndefined();
    expect(cockpitFrom(frame({ front: false, folded: true })).dock?.collapsed).toBe(true);
  });
});
