// A spec a worker carried, written again over a running task: its learning notes checked against the store, and
// nothing over a stopped one.
import { describe, expect, it } from 'vitest';
import { workerCarried } from './spec-answered.js';
import { parseSpec, withSpec, type Spec } from './spec.js';
import { freshStore, recording } from './fixture.js';
import { landedTask } from '../memory/fixture.js';
import { createCurator } from '../memory/curator.js';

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

  it('labels ambiguous legacy citations as uncertain without growing the note on reuse', () => {
    const store = freshStore(), { bus } = recording(), repo = '/r';
    expect(store.ensureTask('2', 'build a list', 'implement').ok).toBe(true);
    const input = { taskId: '2', mode: 'implement', cwd: repo, base: '', line: withSpec('build a list', spec({ writer: '2', notes: ['#999 a retained observation'] })) } as const;
    const context = (): { readonly feedback: readonly string[] } => ({ feedback: [] });
    const first = workerCarried({ store, bus, repo }, input, context);
    if (first === null) throw new Error('missing carried spec');
    expect(parseSpec(first.brief)?.notes).toEqual(['#999 Unverified retained note (provenance unavailable): a retained observation']);
    expect(workerCarried({ store, bus, repo }, { ...input, line: first.brief }, context)).toEqual(first);
    store.close();
  });

  it('rechecks cached worker notes even for the same writer, preserving owner and nonmemory notes', () => {
    const store = freshStore(), { bus } = recording(), repo = '/r';
    landedTask(store, '1');
    expect(store.ensureTask('2', 'build a list', 'implement').ok).toBe(true);
    const curator = createCurator(store, bus, repo);
    const candidate = curator.propose({ text: 'when: a list reloads; cause: storage holds strings; fix: serialize it; check: reload the list', kind: 'project', source: 'task:1', provenance: 'worker' });
    const owner = curator.propose({ text: 'keep the public API stable', kind: 'project', source: 'turn:owner', provenance: 'user' });
    if (!candidate.ok || !owner.ok) throw new Error('missing fixture memory');
    const ownerNote = `#${String(owner.value.id)} keep the public API stable`;
    const input = { taskId: '2', mode: 'implement', cwd: repo, base: '', line: withSpec('build a list', spec({ writer: '2', notes: [`#${String(candidate.value.id)} old cached wording`, ownerNote, 'Owner note: preserve keyboard navigation'] })) } as const;
    const context = (): { readonly feedback: readonly string[]; readonly inGoal: boolean } => ({ feedback: [], inGoal: false });
    const first = workerCarried({ store, bus, repo }, input, context);
    if (first === null) throw new Error('missing carried candidate spec');
    const notes = parseSpec(first.brief)?.notes ?? [];
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain('Unverified lesson candidate (task:1)');
    expect(notes[0]).toContain('when: a list reloads');
    expect(notes.slice(1)).toEqual([ownerNote, 'Owner note: preserve keyboard navigation']);
    expect(store.updateTask('1', { brief: 'a different request' }).ok).toBe(true);
    const later = workerCarried({ store, bus, repo }, { ...input, line: first.brief }, context);
    expect(parseSpec(later?.brief ?? '')?.notes).toEqual([ownerNote, 'Owner note: preserve keyboard navigation']);
    expect(store.memoryById(candidate.value.id)).toMatchObject({ value: { source: 'task:1' } });
    store.close();
  });
});
