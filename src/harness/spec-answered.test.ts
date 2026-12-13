// A spec a worker carried, written again over a running task: its learning notes checked against the store, and
// nothing over a stopped one.
import { describe, expect, it } from 'vitest';
import { workerCarried } from './spec-answered.js';
import { parseSpec, withSpec, type Spec } from './spec.js';
import { freshStore, recording } from './fixture.js';

const WAS = 'return a string of length max';
const CORRECTION = 'never widen a public signature without saying so';

const spec = (over: Partial<Spec> = {}): Spec => ({
  size: 'large',
  files: ['src/truncate.ts'],
  follow: '',
  outOfScope: [],
  acceptance: [{ when: 'a long string is given', shall: WAS }],
  omissions: [{ when: 'this task is done', shall: CORRECTION }, { when: 'the new path is given input', shall: 'validate it and refuse what it cannot use' }],
  interfaces: ['truncate(text, max)'],
  assumptions: [],
  answers: [],
  notes: [],
  dropped: [],
  testsFirst: true,
  ...over,
});

describe('carried learning evidence', () => {
  // A fresh read, 2026-12-08: a task stopped while its start waited had its row written over — `spec compiled` after
  // its stop, `task.compiled` after `task.failed`. A stopped task keeps the line it has, and nothing is said.
  it('writes a carried spec again for a running task, and nothing over a stopped one', () => {
    const store = freshStore(), { bus, seen } = recording(), repo = '/r';
    expect(store.ensureTask('2', 'build a list', 'implement').ok).toBe(true);
    const input = { taskId: '2', mode: 'implement', cwd: repo, base: '', line: withSpec('build a list', spec({ writer: '9' })) } as const;
    const context = (): { readonly feedback: readonly string[]; readonly inGoal: boolean } => ({ feedback: [], inGoal: false });
    const compiled = (): number => seen.filter((e) => e.type === 'task.compiled').length;
    expect(workerCarried({ store, bus, repo }, { ...input, stopped: () => 'killed' }, context)).toEqual({ brief: input.line, refused: '' });
    expect(compiled()).toBe(0);
    expect(workerCarried({ store, bus, repo }, input, context)?.refused).toBe('');
    expect(compiled()).toBe(1);
    store.close();
  });

  // Lessons are handed no more (2026-12-13): a brief kept for this task is handed as it was, its notes too, and one
  // written for another task is floored again without the notes an earlier worker left in it.
  it('keeps this task’s own carried brief whole, and floors another task’s without its notes', () => {
    const store = freshStore(), { bus } = recording(), repo = '/r';
    expect(store.ensureTask('2', 'build a list', 'implement').ok).toBe(true);
    const notes = ['#999 a retained observation', '#7 Unverified lesson candidate (task:1); when: a list reloads'];
    const context = (): { readonly feedback: readonly string[] } => ({ feedback: [] });
    const own = withSpec('build a list', spec({ writer: '2', notes }));
    expect(workerCarried({ store, bus, repo }, { taskId: '2', mode: 'implement', cwd: repo, base: '', line: own }, context)).toEqual({ brief: own, refused: '' });
    const other = workerCarried({ store, bus, repo }, { taskId: '2', mode: 'implement', cwd: repo, base: '', line: withSpec('build a list', spec({ writer: '9', notes })) }, context);
    expect(other?.refused).toBe('');
    expect(parseSpec(other?.brief ?? '')?.notes).toEqual([]);
    store.close();
  });
});
