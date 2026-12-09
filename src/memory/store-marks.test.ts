import { fakeDone } from '../harness/completion-fixture.js';
// A repo's rows move as one: the owner's recreated `~/Desktop/f_0` inherited the old repo's facts and tasks
// because every table keyed them by path alone (2026-09-15).
import { describe, expect, it } from 'vitest';
import { freshStore } from '../harness/fixture.js';
import { forRepo } from './store-repo.js';
import type { Store } from './store.js';

const A = '/repos/a';
const B = '/repos/b';
const ASIDE = '/repos/a@3fa85f64';
const NOW = 1_700_000_000_000;

describe('repo marks', () => {
  it('remembers an id and its roots beside a path, and answers by id as well as by path', () => {
    const store = freshStore();
    expect(store.markOf(A)).toEqual({ ok: true, value: null });
    expect(store.setMark({ repo: A, id: 'id-a', roots: ['r2', 'r1'] }, NOW).ok).toBe(true);
    expect(store.markOf(A)).toEqual({ ok: true, value: { repo: A, id: 'id-a', roots: ['r1', 'r2'], at: NOW } });
    expect(store.setMark({ repo: A, id: 'id-a2', roots: [] }, NOW + 1).ok).toBe(true);
    const replaced = store.markOf(A);
    expect(replaced.ok && replaced.value?.id).toBe('id-a2');
    expect(store.setMark({ repo: B, id: 'id-a2', roots: [] }, NOW + 2).ok).toBe(true);
    const both = store.marksById('id-a2');
    expect(both.ok && both.value.map((m) => m.repo)).toEqual([A, B]);
  });

  // A set-aside's mark left standing over nothing is `^Z`'s receipt (renew.ts); this is what ends it, and only it.
  it('drops the mark at one key and no other', () => {
    const store = freshStore();
    expect(store.setMark({ repo: A, id: 'id-a', roots: [] }, NOW).ok).toBe(true);
    expect(store.setMark({ repo: ASIDE, id: 'id-a', roots: [] }, NOW).ok).toBe(true);
    expect(store.dropMark(ASIDE).ok).toBe(true);
    expect(store.markOf(ASIDE)).toEqual({ ok: true, value: null });
    const kept = store.markOf(A);
    expect(kept.ok && kept.value?.id).toBe('id-a');
  });

  /** One repo's rows, as the sidebar and the board would read them. */
  const filedUnder = (store: Store, repo: string): { readonly facts: readonly string[]; readonly tasks: readonly string[]; readonly goals: readonly string[]; readonly grants: number; readonly events: readonly number[] } => {
    const view = forRepo(store, repo);
    const facts = store.byKind('project', repo);
    const tasks = view.tasks();
    const goals = view.goals();
    const grants = store.grants(repo);
    const events = store.recent(['turn.delta'], 10, repo);
    return {
      facts: facts.ok ? facts.value.map((m) => m.text) : ['unreadable'],
      tasks: tasks.ok ? tasks.value.map((t) => t.brief) : ['unreadable'],
      goals: goals.ok ? goals.value.map((g) => g.line) : ['unreadable'],
      grants: grants.ok ? grants.value.length : -1,
      events: events.ok ? events.value.map((e) => e.seq) : [-1],
    };
  };

  const seeded = (): Store => {
    const store = freshStore();
    expect(store.insertMemory({ text: 'the api boots with npm start', kind: 'project', repo: A }).ok).toBe(true);
    expect(store.insertMemory({ text: 'b is a python service', kind: 'project', repo: B }).ok).toBe(true);
    expect(forRepo(store, A).addTask('add a license', 'implement').ok).toBe(true);
    expect(forRepo(store, B).addTask('add a readme', 'implement').ok).toBe(true);
    expect(forRepo(store, A).addGoal('ship v1').ok).toBe(true);
    expect(store.grant({ repo: A, tool: 'shell', target: 'npm test', createdAt: NOW, expiresAt: NOW + 1, source: 'w1' }).ok).toBe(true);
    expect(store.appendEvent({ seq: 1, at: NOW, type: 'turn.delta', repo: A, turnId: 't1', text: 'hi' }).ok).toBe(true);
    expect(store.appendEvent({ seq: 2, at: NOW + 5, type: 'turn.delta', repo: A, turnId: 't1', text: 'later' }).ok).toBe(true);
    expect(store.setMark({ repo: A, id: 'id-a', roots: ['r1'] }, NOW).ok).toBe(true);
    return store;
  };

  it('moves every row filed under a path — facts, tasks, goals, grants, the transcript, the mark — and no other', () => {
    const store = seeded();
    expect(store.hasRows(A)).toEqual({ ok: true, value: true });
    expect(store.hasRows(ASIDE)).toEqual({ ok: true, value: false });
    expect(fakeDone(store, '1', { adapter: 'codex' }).ok).toBe(true);

    // The transcript moves only up to the moment given: the attach doing the moving keeps its own words.
    expect(store.rekeyRepo(A, ASIDE, { eventsBefore: NOW + 3 })).toEqual({ ok: true, value: { facts: 1, tasks: 1 } });

    expect(filedUnder(store, A)).toEqual({ facts: [], tasks: [], goals: [], grants: 0, events: [2] });
    expect(filedUnder(store, ASIDE)).toEqual({ facts: ['the api boots with npm start'], tasks: ['add a license'], goals: ['ship v1'], grants: 1, events: [1] });
    expect(filedUnder(store, B)).toEqual({ facts: ['b is a python service'], tasks: ['add a readme'], goals: [], grants: 0, events: [] });
    expect(store.taskCounts(A)).toEqual({ ok: true, value: [] });
    expect(store.taskCounts(ASIDE)).toMatchObject({ ok: true, value: [{ repo: ASIDE, state: 'done', review: false, n: 1 }] });
    expect(store.taskOutcomes(A)).toEqual({ ok: true, value: new Map() });
    expect(store.taskOutcomes(ASIDE)).toEqual({ ok: true, value: new Map([['codex', { done: 1, failed: 0 }]]) });
    expect(store.markOf(A)).toEqual({ ok: true, value: null });
    const mark = store.markOf(ASIDE);
    expect(mark.ok && mark.value?.id).toBe('id-a');
    expect(store.hasRows(A)).toEqual({ ok: true, value: false });
    const keys = store.repoKeys();
    expect(keys.ok && [...keys.value].sort()).toEqual([A, B, ASIDE].sort());
  });

  it('keeps the mark the target already carries when two spellings both have one', () => {
    const store = freshStore();
    expect(store.setMark({ repo: '/repos/F_0', id: 'old', roots: [] }, NOW).ok).toBe(true);
    expect(store.setMark({ repo: '/repos/f_0', id: 'new', roots: [] }, NOW + 1).ok).toBe(true);
    expect(store.rekeyRepo('/repos/F_0', '/repos/f_0').ok).toBe(true);
    const mark = store.markOf('/repos/f_0');
    expect(mark.ok && mark.value?.id).toBe('new');
    expect(store.markOf('/repos/F_0')).toEqual({ ok: true, value: null });
  });
});
