// Task row 62, 2026-10-04: `d` on the dry run's finished task #1 opened `diff · #1` saying `no changes yet ·
// watching` for a moment, then `2 files · +2 −1` — the pane said the work had changed nothing while it was only
// still reading what it changed. A finished task is watched by nobody: while its change is read, the pane says
// so; once git has answered nothing, it says that. `watching` stays the word for a task still running.
import { describe, expect, it } from 'vitest';
import { asStamped, type Stamped } from '../../core/events.js';
import { paneOnWorker, rowTexts } from '../../evals/frame-fixture.js';
import { cockpitFrom } from './cockpit-live.js';
import { cockpitScreen, emptyRows } from './cockpit.js';
import type { FrameInput } from './frame.js';

const TASK = '1';
const at = (seq: number): { readonly seq: number; readonly at: number; readonly repo: string } => ({ seq, at: seq, repo: '' });
const FILED: Stamped = asStamped({ type: 'task.created', taskId: TASK, brief: '', compiled: null }, at(0));
const STARTED: Stamped = asStamped({ type: 'task.started', taskId: TASK, workerId: 'w1', adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false }, at(1));
const DONE: Stamped = asStamped({ type: 'task.done', taskId: TASK, summary: 's', confidence: 1, workerId: 'w1', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-1', firstDone: false, reviewOf: null }, at(2));

/** The diff pane of task #1, its state off these events, with what the client holds of its change. */
const diffText = (events: readonly Stamped[], diff: FrameInput['extra']['diff']): string => {
  const f = paneOnWorker({ events, taskId: TASK, now: 10 });
  const drawn = rowTexts(cockpitScreen(cockpitFrom({ ...f, extra: { ...f.extra, diff } })));
  const text = drawn.join('\n');
  expect(text).toContain(`#${TASK} ·`);
  expect(text.indexOf(`#${TASK} ·`)).toBeLessThan(text.search(/reading the diff…|no changes|no diff|merged/u));
  expect(text).not.toContain('changes not counted yet');
  expect(text).not.toContain('last turn');
  return text;
};

describe('an empty diff pane says what it is doing (task row 62)', () => {
  it('reads a finished task’s change rather than saying it has none', () => {
    const drawn = diffText([FILED, STARTED, DONE], null);
    expect(drawn).toContain('reading the diff…');
    expect(drawn).not.toContain('no changes yet');
  });

  it('says a finished task changed nothing once git has answered so, and never `watching`', () => {
    const drawn = diffText([FILED, STARTED, DONE], { taskId: TASK, hunks: [] });
    expect(drawn).toContain('no changes');
    expect(drawn).not.toContain('watching');
  });

  it('names the files its worktree holds uncommitted, so no changes is never read as no work', () => {
    const drawn = diffText([FILED, STARTED, DONE], { taskId: TASK, hunks: [], uncommitted: ['notes.md'] });
    expect(drawn).toContain('1 file uncommitted in its');
    expect(drawn).toContain('notes.md');
  });

  // The R20 review: a read that failed — a task with no branch, a branch gone — left `reading the diff…` for good.
  it('says why it has no diff where git could not be read, and `merged` before anything else', () => {
    const failed = diffText([FILED, STARTED, DONE], { taskId: TASK, hunks: [], unread: 'task #1 has no work yet' });
    expect(failed).toContain('no diff — task #1 has no work');
    expect(failed).not.toContain('reading the diff');
    const merged = asStamped({ type: 'task.merged', taskId: TASK, branch: 'briefy/task-1', files: [], auto: false }, at(3));
    expect(diffText([FILED, STARTED, DONE, merged], null)).toContain('merged');
    expect(diffText([FILED, STARTED, DONE, merged], null)).not.toContain('reading the diff');
  });

  it('keeps `no changes yet · watching` for a task still running', () => {
    expect(diffText([FILED, STARTED], null)).toContain('no changes yet · watching');
    expect(diffText([FILED, STARTED], { taskId: TASK, hunks: [] })).toContain('no changes yet · watching');
  });

  // S205: until the first change, the pane names the files the plan says the task will touch and the commit it forked
  // from — both known from filing and start — under `watching`, where it said nothing else.
  it('names the planned files and the base under `watching` until the first change, and drops them once it ends', () => {
    const created = asStamped({ type: 'task.created', taskId: TASK, brief: 'b', compiled: null, files: ['a.ts', 'b.ts', 'c.ts'] }, at(0));
    const started = asStamped({ type: 'task.started', taskId: TASK, workerId: 'w1', adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, base: '2033e91e4f0b' }, at(1));
    const drawn = diffText([created, started], null).split('\n');
    const head = drawn.findIndex((row) => row.includes('no changes yet · watching'));
    const below = drawn.slice(head + 1, head + 7).map((row) => row.split('│').at(-2)?.trim() ?? '');
    expect(below).toEqual(['', '3 files planned', 'a.ts', 'b.ts', 'c.ts', 'base 2033e91']);
    expect(diffText([created, started, DONE], { taskId: TASK, hunks: [] })).not.toContain('planned');
  });

  it('leaves `watching` out of a pane too narrow for it, and cuts no word', () => {
    const said = (cols: number): string => (emptyRows({ task: TASK, hunks: [] }, cols)[0] ?? []).map((cell) => cell.text).join('');
    expect([said(25), said(24)]).toEqual(['no changes yet · watching', 'no changes yet']);
  });

  // The review of task #693: a planner may send `files: []`, which named none, and the pane then listed nothing although the
  // compiled brief's Scope named the files.
  it('names the brief’s scoped files where the plan named none, an empty list among them', () => {
    const brief = 'add a limiter\n\nSpec:\nSize: small\nScope: src/limit.ts · src/retry.ts';
    const scoped = (files?: readonly string[]): readonly string[] => {
      const created = asStamped({ type: 'task.created', taskId: TASK, brief, compiled: null, ...(files === undefined ? {} : { files: [...files] }) }, at(0));
      const drawn = diffText([created], null).split('\n');
      const head = drawn.findIndex((row) => row.includes('no changes yet · watching'));
      return drawn.slice(head + 1, head + 5).map((row) => row.split('│').at(-2)?.trim() ?? '');
    };
    const listed = ['', '2 files planned', 'src/limit.ts', 'src/retry.ts'];
    expect(scoped()).toEqual(listed);
    expect(scoped([])).toEqual(listed);
  });
});
