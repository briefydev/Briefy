import { expect, it, vi } from 'vitest';
import { fakeDone } from '../harness/completion-fixture.js';
import { freshStore } from '../harness/fixture.js';
import { openDb } from './db.js';
import { requiredTask } from './task-completion.js';
import { taskState } from './task-state.js';
import type { TaskRow } from './store-tasks.js';

const fixture = (brief = 'task') => {
  const store = freshStore();
  const db = openDb(':memory:');
  const read = vi.fn((id: string): TaskRow => requiredTask(store, id));
  const kept = taskState(db, read);
  expect(store.ensureTask('1', brief, 'implement').ok).toBe(true);
  /** Task 1 written, kept as the writer keeps it, and the reads counted from here. */
  const settled = (patch: Parameters<typeof store.updateTask>[1]): void => {
    expect((patch.state === 'done' ? fakeDone(store, '1', patch) : store.updateTask('1', patch)).ok).toBe(true);
    kept.put(read('1'), 1);
    read.mockClear();
  };
  return { store, kept, read, settled, close: () => { db.close(); store.close(); } };
};

it('retains flat characters while growing bodies and reads listing strings by key', () => {
  const { store, kept, read, close } = fixture();
  try {
    let baseline: number | undefined;
    let text = '';
    // Every field starts past its cap (`LISTED_CHARS`, 4,096 for what a listing reads), so growth never shows.
    for (let i = 1; i <= 40; i += 1) {
      text = 'x'.repeat(5000 + 1000 * i);
      expect(fakeDone(store, '1', {
        brief: `${text}\nbody ${text}`, report: `report ${text}`, checkpoint: `checkpoint ${text}`,
        reviewFindings: `findings ${text}`, summary: `summary ${text}`, dependsOn: `["${text}"]`,
        gated: text, lastAction: text, executorExit: text, checks: text, excerpt: text, model: text, name: text,
        workerId: text, worktree: text, branch: text, room: text, rulesHash: text, cardHash: text,
        taskHash: text, base: text, tested: text, landed: text, landsOn: text, goalId: text,
        repo: '/r', state: 'done', adapter: 'codex',
      }).ok).toBe(true);
      kept.put(read('1'), 1);
      baseline ??= kept.retainedCharacters();
      expect(kept.retainedCharacters()).toBe(baseline);
    }
    for (const row of [kept.tasks()[0], kept.page('/r', { at: 0, rid: 0, limit: 1 }).rows[0]]) {
      if (row === undefined) throw new Error('task missing from retained listing');
      read.mockClear();
      expect(row.id).toBe('1');
      expect(row.state).toBe('done');
      expect(row.briefTitle).toBe(`${'x'.repeat(199)}…`);
      expect(row.reported).toBe(true);
      expect(read).toHaveBeenCalledTimes(0);
      expect(row.report).toBe(`report ${text}`);
      expect(row.checkpoint).toBe(`checkpoint ${text}`);
      expect(row.brief).toBe(`${text}\nbody ${text}`);
      expect(row.summary).toBe(`summary ${text}`);
      expect(row.reviewFindings).toBe(`findings ${text}`);
      expect(row.name).toBe(text);
      expect(read.mock.calls).toEqual(Array.from({ length: 6 }, () => ['1']));
    }
    expect(kept.counts()).toMatchObject([{ repo: '/r', state: 'done', n: 1 }]);
    expect(kept.outcomes('/r')).toEqual(new Map([['codex', { done: 1, failed: 0 }]]));
    kept.rekey('/r', '/moved');
    expect(kept.page('/r', { at: 0, rid: 0, limit: 1 })).toEqual({ rows: [], next: null });
    expect(kept.page('/moved', { at: 0, rid: 0, limit: 1 }).rows.map((r) => r.id)).toEqual(['1']);
    kept.remove('1');
    expect(kept.retainedCharacters()).toBe(0);
    expect(kept.tasks()).toEqual([]);
    expect(kept.counts()).toEqual([]);
    expect(kept.outcomes('/moved')).toEqual(new Map());
  } finally {
    close();
  }
});

it('keeps held listings current across state/body updates and returns typed empty fields after deletion', () => {
  const { store, kept, read, settled, close } = fixture('title\nbody');
  try {
    settled({ repo: '/r', state: 'running', report: 'old report', checkpoint: 'checkpoint' });
    const listed = [kept.tasks()[0], kept.page('/r', { at: 0, rid: 0, limit: 1 }).rows[0]];
    expect(read).toHaveBeenCalledTimes(0);
    for (const { state, report } of [
      { state: 'done', report: 'new report' }, { state: 'failed', report: '' }, { state: 'done', report: 'latest report' },
    ]) {
      if (state === 'done') { expect(store.updateTask('1', { state: 'queued' }).ok).toBe(true); expect(fakeDone(store, '1', { report }).ok).toBe(true); }
      else expect(store.updateTask('1', { state, report }).ok).toBe(true);
      kept.put(read('1'), 1);
      read.mockClear();
      expect(listed.map((row) => [row?.state, row?.report, row?.reported])).toEqual(
        Array.from({ length: 2 }, () => [state, report, report !== '']),
      );
      expect(read.mock.calls).toEqual(Array.from({ length: report === '' ? 0 : 2 }, () => ['1']));
    }
    read.mockImplementationOnce(() => { throw new Error('read refused'); });
    expect(() => listed[0]?.brief).toThrow('read refused');
    read.mockClear();
    const unread = [kept.tasks()[0], kept.page('/r', { at: 0, rid: 0, limit: 1 }).rows[0]];
    expect(read).toHaveBeenCalledTimes(0);
    expect(store.deleteTask('1').ok).toBe(true);
    kept.remove('1');
    expect([...listed, ...unread].map((row) => [row?.brief, row?.report, row?.checkpoint])).toEqual(Array.from({ length: 4 }, () => ['', null, null]));
  } finally {
    close();
  }
});

it.each(['repo', 'state', 'adapter', 'reviewOf'])('keeps full %s count keys across updates, long repo rekeys and removal', (field) => {
  const { store, kept, read, close } = fixture();
  const long = 'x'.repeat(201);
  let repo = field === 'repo' ? long : '/r';
  const state = field === 'state' ? long : 'done';
  const adapter = field === 'adapter' ? long : 'codex';
  const reviewOf = field === 'reviewOf' ? long : null;
  const bounds = { at: 0, rid: 0, limit: 1 };
  const expectEmptyRepo = (repo: string): void => {
    expect(kept.counts(repo)).toEqual([]);
    expect(kept.outcomes(repo)).toEqual(new Map());
    expect(kept.page(repo, bounds)).toEqual({ rows: [], next: null });
  };
  try {
    expect(store.updateTask('1', { repo, adapter, reviewOf }).ok).toBe(true);
    // Retention must preserve unknown legacy keys too; only the pure derived state receives this synthetic row.
    const actual = read.getMockImplementation();
    if (actual === undefined) throw new Error('fixture reader missing');
    if (field === 'state') {
      const synthetic = { ...read('1'), state };
      // Long fields refetch through this pure fixture's reader, never the production store.
      read.mockImplementation(() => synthetic);
      kept.put(synthetic, 1);
    }
    else { expect(fakeDone(store, '1').ok).toBe(true); kept.put(read('1'), 1); }
    expect(kept.counts()).toMatchObject([{ repo, state, review: reviewOf !== null, n: 1 }]);
    expect(kept.outcomes(repo)).toEqual(new Map(field === 'state' || field === 'adapter' ? [] : [['codex', { done: 1, failed: 0 }]]));
    expect(kept.page(repo, bounds).rows.map((row) => [row.id, row.repo, row.state, row.adapter, row.reviewOf])).toEqual([['1', repo, state, adapter, reviewOf]]);
    read.mockImplementation(actual);
    expect(store.updateTask('1', { state: 'failed', adapter: 'raw-ollama', reviewOf: '' }).ok).toBe(true);
    kept.put(read('1'), 1);
    expect(kept.counts()).toMatchObject([{ repo, state: 'failed', review: true, n: 1 }]);
    expect(kept.outcomes(repo)).toEqual(new Map([['raw-ollama', { done: 0, failed: 1 }]]));
    for (const to of ['/short', `/moved/${long}`]) {
      expect(store.updateTask('1', { repo: to }).ok).toBe(true);
      read.mockClear();
      kept.rekey(repo, to);
      expectEmptyRepo(repo);
      expect(kept.counts()).toMatchObject([{ repo: to, state: 'failed', review: true, n: 1 }]);
      expect(kept.outcomes(to)).toEqual(new Map([['raw-ollama', { done: 0, failed: 1 }]]));
      expect(read).toHaveBeenCalledTimes(0);
      expect(kept.page(to, bounds).rows.map((row) => [row.id, row.repo])).toEqual([['1', to]]);
      repo = to;
    }
    kept.remove('1');
    expectEmptyRepo(repo);
    expect(kept.counts()).toEqual([]);
  } finally {
    close();
  }
});

it('answers what a listed row says from memory — its words, its waits, its red check — up to the listing cap (scale step 1)', () => {
  const { kept, read, settled, close } = fixture();
  try {
    const waits = JSON.stringify(Array.from({ length: 40 }, (_, i) => String(i)));
    const said = { summary: 's'.repeat(300), lastAction: 'a'.repeat(250), excerpt: 'e'.repeat(300), dependsOn: waits, sharesOn: '["7"]' };
    settled({ repo: '/r', state: 'queued', ...said });
    const [row] = kept.page('/r', { at: 0, rid: 0, limit: 1 }).rows;
    expect([row?.summary, row?.lastAction, row?.excerpt, row?.dependsOn, row?.sharesOn]).toEqual(Object.values(said));
    expect(read).toHaveBeenCalledTimes(0);
  } finally {
    close();
  }
});

it('finds a goal\'s tasks by the goal\'s key in filing order, a long goal id too, through a move and a removal (scale step 1)', () => {
  const { store, kept, read, close } = fixture();
  const long = `g${'9'.repeat(201)}`;
  const put = (id: string, rid: number): void => { kept.put(read(id), rid); };
  try {
    expect([store.ensureTask('2', 'two', 'implement').ok, store.ensureTask('3', 'three', 'implement').ok]).toEqual([true, true]);
    for (const [id, goalId] of [['1', 'g1'], ['2', long], ['3', 'g1']] as const) expect(store.updateTask(id, { goalId }).ok).toBe(true);
    for (const [id, rid] of [['1', 1], ['2', 2], ['3', 3]] as const) put(id, rid);
    expect([kept.ofGoal('g1').map((r) => r.id), kept.ofGoal(long).map((r) => r.id)]).toEqual([['1', '3'], ['2']]);
    expect(store.updateTask('1', { goalId: long }).ok).toBe(true);
    put('1', 1);
    expect([kept.ofGoal('g1').map((r) => r.id), kept.ofGoal(long).map((r) => r.id)]).toEqual([['3'], ['1', '2']]);
    kept.remove('2');
    expect(kept.ofGoal(long).map((r) => r.id)).toEqual(['1']);
  } finally {
    close();
  }
});
