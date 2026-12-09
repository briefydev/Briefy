// The sidebar's model has one owner, `live-sidebar.ts`, split out of `cockpit-live.ts` at its 300-line cap (R7): the
// repos and the state each is in, then the crew. The cockpit draws what it answers and the menu reads the same crew.
import { describe, expect, it, vi } from 'vitest';
import type { Stamped } from '../../core/events.js';
import { SPEC_ROW, stepOf } from '../../core/words.js';
import { frameInput, rowTexts, stamper, wideFrame } from '../../evals/frame-fixture.js';
import { emptyTree, reduceTree, restoreTree } from '../tree.js';
import { initial, reduce } from '../state.js';
import { sidebarRows } from './cockpit-sidebar.js';
import { cockpitFrom } from './cockpit-live.js';
import { sidebarOf, workersOf } from './live-sidebar.js';
import { planFrame, type FrameInput } from './frame.js';
import { compose, renderGrid } from '../../engine/grid.js';
import { layout } from './layout.js';
import { boardRow } from '../../evals/board-fixture.js';
import * as names from './worker-name.js';
import { emptyWatched } from './live-worker.js';
import * as crew from './crew.js';

const AT = 1_000;
const ev = stamper(AT);
const created = (taskId: string): Stamped => ev({ type: 'task.created', taskId, brief: `task ${taskId}`, compiled: null });
const spec = (taskId: string): Stamped => ev({ type: 'task.alert', taskId, kind: 'no-start', detail: SPEC_ROW });
const started = (taskId: string): Stamped => ev({ type: 'task.started', taskId, workerId: `w${taskId}`, adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false });

const row = (repo: string, name: string) => ({ repo, name, attached: true, tasks: 0, counts: {}, branch: 'main', parent: '~', git: 'repo' as const });
const frame = (events: readonly Stamped[], now = AT): FrameInput => {
  const f = wideFrame();
  return { ...f, extra: { ...f.extra, repos: [row(f.repoPath, 'p-map'), row('/home/dev/other', 'other')] }, live: { ...f.live, tree: events.reduce(reduceTree, emptyTree()), now } };
};
const repos = (f: FrameInput) => sidebarOf(f).repos.map((r) => [r.name, r.state, r.focused]);

describe('the repos half', () => {
  it('lights only the repo this client is in, wearing the loudest word of its crew', () => {
    expect(repos(frame([]))).toEqual([['p-map', 'idle', true], ['other', 'idle', false]]);
    expect(repos(frame([created('1'), spec('1')]))).toEqual([['p-map', 'starting', true], ['other', 'idle', false]]);
    expect(repos(frame([created('1'), spec('1'), created('2'), started('2')]))).toEqual([['p-map', 'working', true], ['other', 'idle', false]]);
  });

  it('wears a host failed past its restarts on its row, in place of the branch', () => {
    const f = frame([]);
    const failed = { ...f, extra: { ...f.extra, repos: [row(f.repoPath, 'p-map'), { ...row('/home/dev/other', 'other'), host: 'failed' as const }] } };
    expect(sidebarOf(failed).repos.map((r) => [r.name, r.state, r.host])).toEqual([['p-map', 'idle', undefined], ['other', 'failed', 'failed']]);
    const drawn = rowTexts({ rows: sidebarRows(sidebarOf(failed), { x: 0, y: 0, w: 30, h: 24 }) }).join('\n');
    expect(drawn).toContain('host failed');
    expect(drawn.match(/main/g)).toHaveLength(1);
  });
});

describe('the crew', () => {
  // Task #2551's report attaches real before/after truecolor clay frames at both sizes below.
  // The same permission/deny/end stream was drawn with the historical tree.ts from f3005e941^
  // (blob efd16afa5dc37ce2521d82485f13b862936d4c5c), then the fixed reducer
  // (blob 267bdb60c7ae1275585d254fa3b15476e8fc937e). Only the historical frame keeps the ended worker.
  // The 128 full captures, including every filter, both folds and narrow/collapsed/empty cases,
  // are also preserved in capture commit 8cee242e1 under reports/task-2551/{before,after}.{html,md}.
  it.each([{ columns: 120, rows: 40 }, { columns: 80, rows: 24 }])('removes a denied film from the drawn crew and status bar only when it ends ($columns×$rows)', (size) => {
    const card = ev({
      type: 'permission.request', requestId: 'film-publish', taskId: 'pr-7', workerId: 'film-7',
      tool: 'browser', what: 'publish the filmed page', blastRadius: 'the public page', reversible: false,
      input: { step: 'Publish' },
    });
    const deny = ev({ type: 'permission.decision', requestId: 'film-publish', decision: 'deny' });
    const end = ev({ type: 'worker.ended', taskId: 'pr-7', workerId: 'film-7' });
    const look = { depth: 'truecolor', theme: 'clay' } as const;
    const draw = (events: readonly Stamped[], crewFilter: FrameInput['ui']['crewFilter'] = null) => {
      const base = frame(events);
      const screen = events.reduce(reduce, initial('front'));
      const f = frameInput({
        size, look, live: base.live, extra: base.extra,
        conversation: { ...base.conversation, screen, look, width: size.columns - 2 },
        question: screen.questions[0] ?? null,
        ui: { ...base.ui, crewFilter },
      });
      const rows = renderGrid(compose(planFrame(f), { cols: size.columns, rows: size.rows, ground: '#141413' }));
      const edge = layout(size.columns, size.rows, cockpitFrom(f).geometry).sidebar.w;
      return {
        sidebar: rows.map((line) => line.slice(0, edge)).join('\n'),
        room: rows.map((line) => line.slice(edge)).join('\n'),
      };
    };
    const asking = draw([card]);
    // The name gives way to the task's number, never the number to the name (walk 2, 2026-11-28).
    expect(asking.sidebar).toMatch(/p-m… · pr-7 +asks you/u);
    expect(asking.room).toContain('publish the filmed page');
    expect(asking.room).not.toContain('1 working');
    const denied = draw([card, deny]);
    expect(denied.sidebar).toMatch(/p-map · pr-7 +working/u);
    expect(denied.room).toContain('1 working');
    expect(denied.room).not.toContain('publish the filmed page');
    const ended = draw([card, deny, end]);
    expect(ended.sidebar).not.toContain('p-map · pr-7');
    expect(ended.room).not.toContain('1 working');
    expect(ended.room).toContain('no worker on this pane');
    const filtered = draw([card, deny, end], 'working');
    expect(filtered.sidebar).toContain('none working');
    expect(filtered.sidebar).toContain('click ▾ to see all');
  });

  it.each([2_000, 20_000])('keeps worker presentations across board keys and updates one task at %i rows', (count) => {
    const base = frame([]);
    const wire = Array.from({ length: count }, (_, i) => ({ ...boardRow(i, 'running'), at: AT, updatedAt: AT }));
    const f: FrameInput = { ...base, watched: emptyWatched, live: { ...base.live, tree: restoreTree(wire), now: AT + 5_000, alive: true } };
    const faces = vi.spyOn(names, 'faceSaid');
    const words = vi.spyOn(crew, 'wordFor');
    try {
      const first = workersOf(f);
      expect(faces.mock.calls.length).toBeGreaterThan(0);
      faces.mockClear();
      words.mockClear();
      const down = { ...f, ui: { ...f.ui, boardAt: '2' } };
      expect(workersOf(down).workers).toBe(first.workers);
      expect(faces).not.toHaveBeenCalled();
      expect(words).not.toHaveBeenCalled();
      const row = wire[0];
      if (row === undefined) throw new Error('missing task 1');
      const tree = reduceTree(f.live.tree, ev({ type: 'task.row', taskId: row.id, row: { ...row, name: 'renamed' } }));
      const changed = workersOf({ ...down, live: { ...down.live, tree } });
      expect(changed.workers.find((w) => w.taskId === '1')?.name).toBe('renamed');
      expect(changed.workers.find((w) => w.taskId === '2')).toBe(first.workers.find((w) => w.taskId === '2'));
      expect(faces).toHaveBeenCalledTimes(1);
      expect(words).toHaveBeenCalledTimes(2);
      faces.mockClear();
      expect(workersOf({ ...down, live: { ...down.live, tree, now: f.live.now + 100 } }).workers).toBe(changed.workers);
      expect(faces).not.toHaveBeenCalled();
      const quiet = workersOf({ ...down, live: { ...down.live, tree, now: AT + 120_000 } });
      expect(quiet.workers.find((w) => w.taskId === '1')?.label).toContain('quiet 2m');
      const dismissed = reduceTree(tree, ev({ type: 'task.row', taskId: '1', row: null }));
      const remaining = workersOf({ ...down, live: { ...down.live, tree: dismissed } });
      expect(remaining.workers).toHaveLength(count - 1);
      expect(remaining.workers.some((w) => w.taskId === '1')).toBe(false);
    } finally { faces.mockRestore(); words.mockRestore(); }
  });

  it('stands a row for a task whose worker is still being made, naming its step and its clock', () => {
    const [starting] = sidebarOf(frame([created('1'), spec('1')], AT + 6_000)).workers;
    expect(starting).toMatchObject({ taskId: '1', state: 'starting', label: `${stepOf(SPEC_ROW)} · 0m06s` });
  });

  it('is the one answer the cockpit draws and the menu reads', () => {
    const f = frame([created('1'), spec('1'), created('2'), started('2')]);
    // The gear's foot is `live-tabs.ts`'s to add, and only where it fits.
    expect(cockpitFrom(f).sidebar).toEqual({ ...sidebarOf(f), foot: cockpitFrom(f).sidebar.foot });
    expect(workersOf(f).workers).toEqual(sidebarOf(f).workers);
  });
});
