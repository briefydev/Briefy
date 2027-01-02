// The events a view replays are the ones its bus stamped (2026-09-21): a bare folder is keyed '' in the store
// and stamped by its folder on the bus, and reading '' as "no filter" opened it on every repo's transcript.
import { describe, expect, it, vi } from 'vitest';
import { fakeDone, preparedDone } from '../harness/completion-fixture.js';
import { freshStore } from '../harness/fixture.js';
import { join } from 'node:path';
import { tempDir } from '../workers/fixture.js';
import { openDb } from './db.js';
import { openStore, type Store, type TaskPatch, type TaskRow } from './store.js';
import { createCurator, forOwner } from './curator.js';
import { forRepo, keptHere, toldFor, onlyWork } from './store-repo.js';
import { saidHere } from './store-memories.js';
import { taskStore } from './store-tasks.js';
import { SCOPES } from './store-events.js';
import { createBus, stampedSchema, type Stamped } from '../core/events.js';
import type { Result } from '../core/result.js';
import { boardHandlers } from '../harness/board-list.js';

const reads = vi.hoisted(() => ({ rows: 0, queries: 0, indexRows: 0, indexQueries: 0, bulkBodies: 0, failWrites: false }));
const expectTaskReads = (rows: number, queries = rows): void => { expect([reads.rows, reads.queries]).toEqual([rows, queries]); };
const completeMeasured = (complete: () => Result<void, Error>): void => {
  expect(complete().ok).toBe(true);
  expectTaskReads(2);
  reads.rows = reads.queries = 0;
};
const snapshot = vi.hoisted(() => ({ after: (): void => undefined }));
vi.mock('./db.js', async (load) => {
  const real = await load<typeof import('./db.js')>();
  return { ...real, openDb: (path: string) => {
    const db = real.openDb(path);
    return { ...db, prepare: (sql: string): ReturnType<typeof db.prepare> => {
      const s = db.prepare(sql);
      if (sql.startsWith('UPDATE tasks SET') || sql === 'DELETE FROM tasks WHERE id = ?' || sql.startsWith('DELETE FROM events')) return { ...s, run: (...p) => {
        if (reads.failWrites) throw new Error('task write refused');
        return s.run(...p);
      } };
      const task = /SELECT\b.*\bFROM tasks\b/isu.test(sql);
      if (!task && !/SELECT\b.*\bFROM task_keys\b/isu.test(sql)) return s;
      const count = (n: number): void => {
        if (task) { reads.rows += n; reads.queries += 1; }
        else { reads.indexRows += n; reads.indexQueries += 1; }
      };
      return { ...s,
        all: (...p) => { const rows = s.all(...p); count(rows.length); if (task) reads.bulkBodies += rows.filter((r) => Object.hasOwn(r, 'report')).length; if (sql.includes('ORDER BY at ASC, rowid ASC')) snapshot.after(); return rows; },
        get: (...p) => { const row = s.get(...p); count(Number(row !== undefined)); return row; },
      };
    } };
  } };
});

const A = '/r/api';
const B = '/r/site';
const BARE = '/home/f_test';
const TYPES = ['turn.started'];
const TAIL = 10;

const turn = (seq: number, input: string, repo?: string): Stamped => ({ type: 'turn.started', turnId: `t${String(seq)}`, kind: 'chat', input, seq, at: seq, ...(repo === undefined ? {} : { repo }) });

const inputs = (rows: ReturnType<ReturnType<typeof freshStore>['recent']>): readonly string[] => (rows.ok ? rows.value.map((e) => ('input' in e ? String(e.input) : '')) : ['unreadable']);
const nextOf = (value: unknown): unknown => typeof value === 'object' && value !== null && 'next' in value ? value.next : null;
const taskFrom = (rows: Result<readonly TaskRow[], Error>, id: string): TaskRow => {
  if (!rows.ok) throw rows.error;
  const row = rows.value.find((r) => r.id === id);
  if (row === undefined) throw new Error(`task #${id} missing from listing`);
  return row;
};
const countsOf = (store: Store) => {
  const rows = store.taskCounts();
  if (!rows.ok) throw rows.error;
  return new Map(rows.value.map((r) => [`${r.repo}:${r.state}:${String(r.review)}`, { n: r.n, until: r.until }]));
};
const expectEmptyTasks = (store: Store): void => {
  expect(store.tasks()).toEqual({ ok: true, value: [] });
  expect(store.taskCounts()).toEqual({ ok: true, value: [] });
  expect(store.taskOutcomes(A)).toEqual({ ok: true, value: new Map() });
};
const filedHistory = async (n: number, patch: (i: number) => TaskPatch = () => ({ repo: A, adapter: 'codex', state: 'done' })) => {
  const path = join(await tempDir(), 'briefy.db');
  const store = freshStore(path);
  for (let i = 1; i <= n; i += 1) {
    const next = patch(i);
    store.ensureTask(String(i), `task ${String(i)}`, 'implement');
    expect((next.state === 'done' ? fakeDone(store, String(i), next) : store.updateTask(String(i), next)).ok).toBe(true);
  }
  return { path, store, reopen: () => {
    store.close();
    const live = freshStore(path);
    return { live, view: forRepo(live, A) };
  } };
};

describe('forRepo: the events a view replays', () => {
  const stamped = (): ReturnType<typeof freshStore> => {
    const store = freshStore();
    for (const e of [turn(1, 'legacy'), turn(2, 'in api', A), turn(3, 'in site', B), turn(4, 'in the bare folder', BARE), turn(5, 'api again', A), turn(6, 'stamped empty', '')]) expect(store.appendEvent(e).ok).toBe(true);
    return store;
  };

  // `from` asks by meaning — "this week" — and a view that drops it reads all time.
  it('reads from a seq or a moment through the view, as the raw store does', () => {
    const store = stamped();
    expect(inputs(forRepo(store, A).recent(TYPES, TAIL, A, { at: 3 }))).toEqual(['api again']);
    expect(inputs(forRepo(store, A).recent(TYPES, TAIL, A, { seq: 5 }))).toEqual(['api again']);
    expect(inputs(store.recent(TYPES, TAIL, undefined, { at: 5 }))).toEqual(['api again', 'stamped empty']);
  });

  it('a repo replays its own stamp; a bare folder replays its folder’s, never every repo’s', () => {
    const store = stamped();
    expect(inputs(forRepo(store, A).recent(TYPES, TAIL))).toEqual(['in api', 'api again']);
    expect(inputs(forRepo(store, B).recent(TYPES, TAIL))).toEqual(['in site']);
    // The bare view: the store keyed '' (no tasks, no goals), the events by the folder the bus stamps.
    expect(inputs(forRepo(store, '', BARE).recent(TYPES, TAIL))).toEqual(['in the bare folder']);
  });

  it('the raw store: no repo is everything, and "" is only what carries no stamp — the key absent, or empty', () => {
    const store = stamped();
    expect(inputs(store.recent(TYPES, TAIL))).toEqual(['legacy', 'in api', 'in site', 'in the bare folder', 'api again', 'stamped empty']);
    expect(inputs(store.recent(TYPES, TAIL, ''))).toEqual(['legacy', 'stamped empty']);
    // A path that is a prefix of another, or has a `_` in it, matches itself alone (the escape, R20).
    expect(store.appendEvent(turn(7, 'in f_tes', '/home/f_tes')).ok).toBe(true);
    expect(store.appendEvent(turn(8, 'in fxtest', '/home/fxtest')).ok).toBe(true);
    expect(inputs(store.recent(TYPES, TAIL, BARE))).toEqual(['in the bare folder']);
    expect(inputs(store.recent(TYPES, TAIL, '/home/f_tes'))).toEqual(['in f_tes']);
  });
});

// A quiet repo's tail read back through every row of the log takes 200–460 ms on 80,227 rows, held on the daemon's loop
// at every switch to it. Its stamp is read through the stamp's own index, made where missing at a writer's open: the
// plan says so, whatever the rows. An index of stamp and seq alone walks the whole repo for a rare type, so the type is
// sought in the index too, and that first shape is dropped at a writer's open.
describe('a repo’s rows, by the stamp’s index', () => {
  it('seeks a repo’s rows of a type through the index a writer’s open made', async () => {
    const path = join(await tempDir(), 'events.db');
    const opened = openStore(path);
    if (!opened.ok) throw opened.error;
    opened.value.close();
    const earlier = openDb(path);
    earlier.exec("CREATE INDEX events_repo ON events (json_extract(body, '$.repo'), seq)");
    earlier.close();
    const again = openStore(path);
    if (!again.ok) throw again.error;
    again.value.close();
    const db = openDb(path);
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT seq FROM events WHERE type IN (SELECT value FROM json_each(?)) AND ${SCOPES.repo} ORDER BY seq DESC LIMIT 5`).all(JSON.stringify(TYPES), A).map((row) => String(row['detail']));
    const made = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'events_repo%'").all().map((row) => String(row['name']));
    db.close();
    expect(plan.join(' · ')).toContain('INDEX events_repo_type (<expr>=? AND type=?');
    expect(made).toEqual(['events_repo_type']);
  });
});

// The rows a view lists: a bare folder owns no task and no goal — nothing is filed there (`delegated.ts beforeFiling`)
// — and `''` is every bare folder at once. Read as the folder's, one folder's failed goal would sit on the board of
// every bare folder opened after it.
const listed = <T>(rows: Result<readonly T[], Error>, of: (row: T) => string): readonly string[] => (rows.ok ? rows.value.map(of) : ['unreadable']);

describe('forRepo: the rows a view lists', () => {
  it('forgets completed tasks from kept views with bounded reads, and never files their ids again', async () => {
    for (const n of [0, 256]) {
      const { store } = await filedHistory(n, () => ({ repo: B, adapter: 'codex', state: 'done' }));
      const remaining = Math.max(0, n - 1);
      const view = forRepo(store, A);
      const demo = view.addTask('dry run', 'implement');
      if (!demo.ok) throw demo.error;
      expect(fakeDone(store, demo.value, { adapter: 'codex', state: 'done' }).ok).toBe(true);
      expect(view.taskCounts()).toMatchObject({ ok: true, value: [{ repo: A, state: 'done', n: 1 }] });
      expect(view.taskOutcomes(A)).toEqual({ ok: true, value: new Map([['codex', { done: 1, failed: 0 }]]) });
      reads.rows = reads.queries = reads.indexRows = reads.indexQueries = 0;
      expect(store.forgetTasks([demo.value, '1', demo.value, 'absent'])).toEqual({ ok: true, value: undefined });
      expectEmptyTasks(view);
      expect(store.tasksIn(A)).toEqual({ ok: true, value: { rows: [], next: null } });
      expect(store.taskCounts(B)).toMatchObject({ ok: true, value: remaining === 0 ? [] : [{ repo: B, state: 'done', n: remaining }] });
      expect(store.taskOutcomes(B)).toEqual({ ok: true, value: new Map(remaining === 0 ? [] : [['codex', { done: remaining, failed: 0 }]]) });
      expect([reads.rows, reads.queries]).toEqual([0, 0]);
      expect(reads.indexRows).toBeLessThanOrEqual(3);
      expect(reads.indexQueries).toBeLessThanOrEqual(5);
      expect(listed(store.tasks(), (r) => r.id)).toEqual(Array.from({ length: remaining }, (_, i) => String(i + 2)));
      if (n === 0) expect(store.taskCounts()).toEqual({ ok: true, value: [] });
      // Advance SQLite's rowid; the forgotten highest numeric id still stays taken (`short-jobs.ts TASK_HIGH`).
      expect(store.ensureTask('later', 'a later row', 'implement').ok).toBe(true);
      const next = String(Number(demo.value) + 1);
      expect(view.addTask('my first task', 'implement')).toEqual({ ok: true, value: next });
      expect(view.tasks()).toMatchObject({ ok: true, value: [{ id: next, brief: 'my first task', state: 'queued' }] });
      expect(view.taskCounts()).toMatchObject({ ok: true, value: [{ repo: A, state: 'queued', n: 1 }] });
      expect(view.taskOutcomes(A)).toEqual({ ok: true, value: new Map() });
      store.close();
    }
  });

  it.each([16, 256])('deletes and forgets tasks from kept lookups, counts and outcomes without reading unrelated history (%i tasks)', async (n) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
    try {
      const history = await filedHistory(n, (i) => {
        clock.mockReturnValue(i + 10);
        return { repo: i <= 4 ? A : B, adapter: i === 2 || i === 4 ? 'raw-ollama' : 'codex', state: i === 2 ? 'failed' : 'done' };
      });
      const { live, view } = history.reopen();
      reads.rows = reads.queries = reads.indexRows = reads.indexQueries = 0;
      reads.failWrites = true;
      expect(live.deleteTask('1')).toMatchObject({ ok: false, error: { message: 'task write refused' } });
      expect(live.forgetTasks(['1'])).toMatchObject({ ok: false, error: { message: 'task write refused' } });
      reads.failWrites = false;
      expect(live.task('1')).toMatchObject({ ok: true, value: { id: '1', repo: A, state: 'done' } });
      expect(listed(view.tasks(), (r) => r.id)).toEqual(['1', '2', '3', '4']);
      expect(countsOf(view)).toEqual(new Map([[`${A}:done:false`, { n: 3, until: 14 }], [`${A}:failed:false`, { n: 1, until: 12 }]]));
      expect(view.taskOutcomes(A)).toEqual({ ok: true, value: new Map([['codex', { done: 2, failed: 0 }], ['raw-ollama', { done: 1, failed: 1 }]]) });
      const before = [view.tasks(), view.taskCounts(), view.taskOutcomes(A)];
      expect(live.ensureTask('unrelated', 'another repository', 'implement')).toEqual({ ok: true, value: undefined });
      expect(fakeDone(live, 'unrelated', { repo: B, state: 'done', adapter: 'codex' })).toEqual({ ok: true, value: undefined });
      reads.rows = reads.queries = reads.indexRows = reads.indexQueries = 0;
      const after = [view.tasks(), view.taskCounts(), view.taskOutcomes(A)];
      // Returning retained rows needs no body reads; deep equality below intentionally follows their body getters.
      expect([reads.rows, reads.queries, reads.indexRows, reads.indexQueries]).toEqual([0, 0, 4, 1]);
      expect(after).toEqual(before);
      reads.rows = reads.queries = reads.indexRows = reads.indexQueries = 0;
      expect(live.forgetTasks(['1', '4', '4', 'absent'])).toEqual({ ok: true, value: undefined });
      expect(view.tasksIn(A, { limit: 1 })).toMatchObject({ ok: true, value: { rows: [{ id: '2' }] } });
      expect(countsOf(view)).toEqual(new Map([[`${A}:failed:false`, { n: 1, until: 12 }], [`${A}:done:false`, { n: 1, until: 13 }]]));
      const outcomes = view.taskOutcomes(A);
      expect(outcomes.ok && [...outcomes.value]).toEqual([['raw-ollama', { done: 0, failed: 1 }], ['codex', { done: 1, failed: 0 }]]);
      expect(live.deleteTask('3')).toEqual({ ok: true, value: undefined });
      expect(live.deleteTask('3')).toEqual({ ok: true, value: undefined });
      expect(live.deleteTask('absent')).toEqual({ ok: true, value: undefined });
      expect(view.taskOutcomes(A)).toEqual({ ok: true, value: new Map([['raw-ollama', { done: 0, failed: 1 }]]) });
      expect(live.forgetTasks(['2'])).toEqual({ ok: true, value: undefined });
      expectEmptyTasks(view);
      expect([reads.rows, reads.queries]).toEqual([0, 0]);
      expect(reads.indexRows).toBeLessThanOrEqual(12);
      expect(reads.indexQueries).toBeLessThanOrEqual(16);
      expect(listed(forRepo(live, B).tasks(), (r) => r.id)).toHaveLength(n - 3);
      expect(live.taskOutcomes(B)).toEqual({ ok: true, value: new Map([['codex', { done: n - 3, failed: 0 }]]) });
      expect(live.task('1')).toEqual({ ok: true, value: null });
      live.close();
      const reopened = freshStore(history.path);
      expectEmptyTasks(forRepo(reopened, A));
      expect(reopened.ensureTask('1', 'filed again', 'implement')).toEqual({ ok: true, value: undefined });
      expect(fakeDone(reopened, '1', { repo: A, state: 'done', adapter: 'codex' })).toEqual({ ok: true, value: undefined });
      expect(listed(forRepo(reopened, A).tasks(), (r) => r.brief)).toEqual(['filed again']);
      expect(reopened.taskOutcomes(A)).toEqual({ ok: true, value: new Map([['codex', { done: 1, failed: 0 }]]) });
      reopened.close();
    } finally {
      clock.mockRestore();
      reads.failWrites = false;
    }
  });

  it('keeps tied placement outcomes in filing order as tasks finish, merge and retry', () => {
    const store = freshStore();
    store.ensureTask('1', 'filed first', 'implement');
    store.ensureTask('2', 'filed second', 'implement');
    store.updateTask('1', { repo: A, adapter: 'codex' });
    expect(fakeDone(store, '2', { repo: A, adapter: 'raw-ollama', state: 'done' }).ok).toBe(true);
    const completeFirst = preparedDone(store, '1');
    const order = (): readonly string[] => {
      const out = store.taskOutcomes(A);
      if (!out.ok) throw out.error;
      return [...out.value.keys()];
    };
    reads.rows = reads.queries = 0;
    expect(order()).toEqual(['raw-ollama']);
    // The guarded completion reads its before row and refreshes its derived contribution.
    completeMeasured(completeFirst);
    expect(order()).toEqual(['codex', 'raw-ollama']);
    store.updateTask('1', { state: 'merged' });
    expect(order()).toEqual(['codex', 'raw-ollama']);
    expect(store.updateTask('1', { state: 'queued' }).ok).toBe(true);
    expect(order()).toEqual(['raw-ollama']);
    expect(store.updateTask('1', { state: 'running' }).ok).toBe(true);
    expect(order()).toEqual(['raw-ollama']);
    store.updateTask('1', { state: 'failed' });
    expect(order()).toEqual(['codex', 'raw-ollama']);
    // Merged, queued retry, running and failed each refresh only their own contribution.
    expectTaskReads(4);
    store.close();
  });

  it('keeps exact counts without task scans, including a transition queued during initialization', async () => {
    let at = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => at);
    try {
      for (const n of [16, 256]) {
        const { path, store: seed } = await filedHistory(n, (i) => {
          at = i + 10;
          return { repo: A, adapter: 'codex', state: 'done' };
        });
        seed.close();
        const changed = Promise.withResolvers<Result<void, Error>>();
        snapshot.after = () => {
          snapshot.after = () => undefined;
          queueMicrotask(() => {
            at = 500;
            changed.resolve(live.updateTask('1', { state: 'failed' }));
          });
        };
        const live = freshStore(path);
        expect(await changed.promise).toEqual({ ok: true, value: undefined });
        reads.rows = reads.queries = reads.indexRows = reads.indexQueries = 0;
        expect(countsOf(live)).toEqual(new Map([[`${A}:failed:false`, { n: 1, until: 500 }], [`${A}:done:false`, { n: n - 1, until: n + 10 }]]));
        expect(live.taskOutcomes(A)).toEqual({ ok: true, value: new Map([['codex', { done: n - 1, failed: 1 }]]) });
        expect([reads.rows, reads.queries, reads.indexRows, reads.indexQueries]).toEqual([0, 0, 0, 0]);
        at = 600;
        expect(live.updateTask('1', { repo: B, reviewOf: '2' }).ok).toBe(true);
        at = 700;
        expect(live.updateTask(String(n), { reviewOf: '2' }).ok).toBe(true);
        expect(countsOf(live)).toEqual(new Map([[`${B}:failed:true`, { n: 1, until: 600 }], [`${A}:done:false`, { n: n - 2, until: n + 9 }], [`${A}:done:true`, { n: 1, until: 700 }]]));
        at = 800;
        expect(live.updateTask('2', { lastAction: 'still current' }).ok).toBe(true);
        reads.failWrites = true;
        expect(live.updateTask('2', { state: 'failed' })).toMatchObject({ ok: false, error: { message: 'task write refused' } });
        reads.failWrites = false;
        expect(countsOf(forRepo(live, A))).toEqual(new Map([[`${A}:done:false`, { n: n - 2, until: 800 }], [`${A}:done:true`, { n: 1, until: 700 }]]));
        expect(countsOf(forRepo(live, ''))).toEqual(new Map());
        expect([reads.rows, reads.queries]).toEqual([3, 3]);
        expect(reads.indexRows).toBeLessThanOrEqual(12);
        expect(reads.indexQueries).toBeLessThanOrEqual(12);
        live.close();
      }
    } finally {
      clock.mockRestore();
      reads.failWrites = false;
      snapshot.after = () => undefined;
    }
  });

  it('serves repository tasks and shared-store boards with bounded reads after writes, moves and reopen', async () => {
    for (const n of [16, 256]) {
      const { path, store: seed } = await filedHistory(n, (i) => ({ repo: i <= 2 ? A : B }));
      const body = 'saved report '.repeat(1000);
      expect(seed.updateTask('2', { brief: 'task 2\nlong brief body', report: body, checkpoint: body, summary: 'saved summary' }).ok).toBe(true);
      seed.close();
      reads.bulkBodies = 0;
      const store = freshStore(path);
      expect(reads.bulkBodies).toBe(0);
      const view = forRepo(store, A);
      const page = view.tasksIn(A, { limit: 2 });
      if (!page.ok) throw page.error;
      for (const rows of [store.tasks(), view.tasks(), { ok: true, value: page.value.rows } as const]) {
        const row = taskFrom(rows, '2');
        reads.rows = reads.queries = 0;
        expect(row.report).toBe(body);
        expect(row.checkpoint).toBe(body);
        expect(row.brief).toBe('task 2\nlong brief body');
        // Each field reads the current body through its own indexed lookup.
        expect([reads.rows, reads.queries]).toEqual([3, 3]);
      }
      const list = new Map(boardHandlers(store, A, undefined)).get('board.list');
      if (list === undefined) throw new Error('board.list is absent');
      reads.rows = reads.queries = reads.indexRows = reads.indexQueries = 0;
      expect(listed(view.tasks(), (r) => r.id)).toEqual(['1', '2']);
      const first = await list({ limit: 1 });
      expect(first).toMatchObject({ ok: true, value: { rows: [{ id: '1', brief: 'task 1', state: 'queued' }] } });
      const cursor = first.ok ? nextOf(first.value) : null;
      expect(typeof cursor).toBe('string');
      const whole = await list({});
      expect([reads.rows, reads.queries, reads.indexRows, reads.indexQueries]).toEqual([0, 0, 6, 3]);
      expect(whole).toMatchObject({ ok: true, value: [{ id: '1' }, { id: '2', summary: 'saved summary' }] });
      const complete = preparedDone(store, '2', { state: 'done', brief: 'changed\nbody', report: 'saved report' });
      reads.rows = reads.queries = 0;
      completeMeasured(complete);
      expect(store.updateTask('3', { repo: A }).ok).toBe(true);
      expect(store.updateTask('1', { repo: B }).ok).toBe(true);
      expect(store.ensureTask('2', 'must not replace', 'review').ok).toBe(true);
      expect(await list({ limit: 2, after: cursor })).toMatchObject({ ok: true, value: { rows: [{ id: '2', brief: 'changed', state: 'done', reported: true }, { id: '3' }], next: null } });
      expect(await list(undefined)).toMatchObject({ ok: true, value: [{ id: '2', brief: 'changed', state: 'done', reported: true }, { id: '3' }] });
      expect(view.tasksIn(B)).toMatchObject({ ok: true, value: { rows: [{ id: '2' }, { id: '3' }], next: null } });
      expect(listed(store.tasks(), (r) => r.id)).toHaveLength(n);
      // Each repo move refreshes only its own row; board/index reads add no body reads.
      expectTaskReads(2);
      reads.rows = reads.queries = 0;
      expect(store.updateTask('absent', { state: 'done' })).toMatchObject({ ok: false, error: { message: 'task completion requires writeRowEvent and a receipt' } });
      expect(store.updateTask('absent', { lastAction: 'no row to update' }).ok).toBe(true);
      expect([reads.rows, reads.queries]).toEqual([0, 1]);
      reads.rows = reads.queries = reads.indexRows = reads.indexQueries = 0;
      expect(store.rekeyRepo(A, B)).toEqual({ ok: true, value: { facts: 0, tasks: 2 } });
      expect(await list({})).toEqual({ ok: true, value: [] });
      expect(forRepo(store, B).tasksIn(B, { limit: 2 })).toMatchObject({ ok: true, value: { rows: [{ id: '1' }, { id: '2', state: 'done' }] } });
      expect(store.taskCounts(A)).toEqual({ ok: true, value: [] });
      const counted = store.taskCounts(B);
      expect(counted.ok && new Map(counted.value.map((r) => [r.state, r.n]))).toEqual(new Map([['queued', n - 1], ['done', 1]]));
      expect(reads.indexRows).toBeLessThanOrEqual(12);
      expect(reads.indexQueries).toBeLessThanOrEqual(12);
      expect([reads.rows, reads.queries]).toEqual([0, 0]);
      expect(store.ensureTask('new', 'new task', 'implement')).toEqual({ ok: true, value: undefined });
      expect(store.updateTask('new', { repo: A })).toEqual({ ok: true, value: undefined });
      reads.rows = reads.queries = reads.indexRows = reads.indexQueries = 0;
      expect(await list({})).toMatchObject({ ok: true, value: [{ id: 'new', brief: 'new task', state: 'queued' }] });
      expect(store.taskCounts(A)).toMatchObject({ ok: true, value: [{ repo: A, state: 'queued', n: 1 }] });
      expect(store.deleteTask('new')).toEqual({ ok: true, value: undefined });
      expect(await list({})).toEqual({ ok: true, value: [] });
      expect(store.taskCounts(A)).toEqual({ ok: true, value: [] });
      expect([reads.rows, reads.queries, reads.indexRows, reads.indexQueries]).toEqual([0, 0, 1, 2]);
      store.close();
    }
  });

  it('keeps completed outcomes current with bounded task reads as history grows', async () => {
    for (const n of [16, 256]) {
      const history = await filedHistory(n);
      const { live, view } = history.reopen();
      reads.rows = reads.queries = 0;
      expect(view.taskOutcomes(B)).toEqual({ ok: true, value: new Map([['codex', { done: n, failed: 0 }]]) });
      expect(forRepo(live, '').taskOutcomes(A)).toEqual({ ok: true, value: new Map() });
      expect([reads.rows, reads.queries]).toEqual([0, 0]);
      expect(live.updateTask('1', { state: 'failed' }).ok).toBe(true);
      expect(live.updateTask('1', { state: 'failed' }).ok).toBe(true);
      expect(live.updateTask('2', { state: 'merged' }).ok).toBe(true);
      expect(view.taskOutcomes(A)).toEqual({ ok: true, value: new Map([['codex', { done: n - 1, failed: 1 }]]) });
      expect(live.updateTask('1', { repo: B, adapter: 'raw-ollama' }).ok).toBe(true);
      expect(live.taskOutcomes(A)).toEqual({ ok: true, value: new Map([['codex', { done: n - 1, failed: 0 }]]) });
      expect(live.taskOutcomes(B)).toEqual({ ok: true, value: new Map([['raw-ollama', { done: 0, failed: 1 }]]) });
      expect(live.updateTask('1', { state: 'queued' }).ok).toBe(true);
      expect(live.taskOutcomes(B)).toEqual({ ok: true, value: new Map() });
      expect([reads.rows, reads.queries]).toEqual([5, 5]);
      reads.rows = reads.queries = 0;
      expect(live.updateTask('1', { state: 'running' }).ok).toBe(true);
      expect(live.taskOutcomes(B)).toEqual({ ok: true, value: new Map() });
      expect([reads.rows, reads.queries]).toEqual([1, 1]);
      live.close();
    }
  });

  it('a bare folder lists no task and no goal, whatever the store holds with no repo; a repo lists its own', () => {
    const store = freshStore();
    expect(forRepo(store, A).addTask('add a license', 'implement').ok).toBe(true);
    expect(forRepo(store, A).addGoal('ship v1').ok).toBe(true);
    // What another bare folder's view wrote (no stamp at all), and a row v15 stamped as belonging to no repo.
    expect(forRepo(store, '', '/home/f_1').addTask('build a todo app', 'implement').ok).toBe(true);
    expect(forRepo(store, '', '/home/f_1').addGoal('a todo app, planned').ok).toBe(true);
    const legacy = store.addTask('a row from before repos were told apart', 'implement');
    expect(legacy.ok && store.updateTask(legacy.value, { repo: '' }).ok).toBe(true);
    const bare = forRepo(store, '', BARE);
    expect([listed(bare.tasks(), (t) => t.brief), listed(bare.goals(), (g) => g.line)]).toEqual([[], []]);
    expect([listed(forRepo(store, A).tasks(), (t) => t.brief), listed(forRepo(store, A).goals(), (g) => g.line)]).toEqual([['add a license'], ['ship v1']]);
    // Nothing is lost: the store keeps every row, and no folder claims the ones that belong to no repo.
    expect(listed(store.tasks(), (t) => t.brief)).toHaveLength(3);
  });
});

// g52: a board read every repo's rows to show its own, all at once. A view's tasks are read by the index now, a page
// at a time, and every page read through equals the whole list exactly as it was — same rows, same order.
describe('forRepo: a repo’s tasks, paged', () => {
  const filed = (perRepo: number): ReturnType<typeof freshStore> => {
    const store = freshStore();
    for (let i = 0; i < perRepo; i += 1) for (const repo of [A, B]) expect(forRepo(store, repo).addTask(`${repo} ${String(i)}`, 'implement').ok).toBe(true);
    return store;
  };
  const allPages = (view: ReturnType<typeof forRepo>, limit: number, between: () => void = () => undefined): readonly string[] => {
    const ids: string[] = [];
    let after: string | undefined;
    for (;;) {
      const page = view.tasksIn('', { limit, ...(after === undefined ? {} : { after }) });
      if (!page.ok) throw page.error;
      expect(page.value.rows.length).toBeLessThanOrEqual(limit);
      ids.push(...page.value.rows.map((t) => t.id));
      if (page.value.next === null) return ids;
      after = page.value.next;
      between();
    }
  };

  it('every page read through is the whole list: the same rows in the same order as filtering every repo’s', () => {
    const store = filed(25);
    const filteredOfAll = listed(store.tasks(), (t) => (t.repo === A ? t.id : '')).filter((id) => id !== '');
    expect(listed(forRepo(store, A).tasks(), (t) => t.id)).toEqual(filteredOfAll);
    for (const limit of [1, 7, 25, 50]) expect(allPages(forRepo(store, A), limit)).toEqual(filteredOfAll);
  });

  it('a page holds what was asked whether the repo has 100 rows or 1,000, and the last says no page follows', () => {
    for (const perRepo of [100, 1000]) {
      const page = forRepo(filed(perRepo), A).tasksIn(A, { limit: 20 });
      expect(page.ok && [page.value.rows.length, page.value.rows.every((t) => t.repo === A)]).toEqual([20, true]);
    }
    const last = forRepo(filed(20), A).tasksIn(A, { limit: 20 });
    expect(last.ok && [last.value.rows.length, last.value.next]).toEqual([20, null]);
  });

  // Review of #819: `at > ? OR (at = ? AND rowid > ?)` searched the index on `repo=?` alone, so page k walked every
  // row of the k-1 pages before it. The page the store prepares must start its index range at the cursor.
  it('a later page starts at its cursor in the index, never walking the rows of the pages before it', async () => {
    const path = join(await tempDir(), 'briefy.db');
    freshStore(path).close();
    const db = openDb(path);
    const prepared: string[] = [];
    taskStore({ ...db, prepare: (sql) => (prepared.push(sql), db.prepare(sql)) });
    const page = prepared.find((sql) => sql.includes('LIMIT ?')) ?? '';
    const numbers = Array.from({ length: page.split('?').length - 2 }, () => 1);
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${page}`).all(A, ...numbers).map((r) => String(r['detail']));
    db.close();
    expect(plan).toContain('SEARCH task_keys USING INDEX task_keys_repo_at (repo=? AND at>?)');
  });

  it('a row filed or changed between two pages is neither repeated nor skipped', () => {
    const store = filed(10);
    const view = forRepo(store, A);
    let round = 0;
    const read = allPages(view, 3, () => {
      round += 1;
      expect(view.addTask(`filed between pages ${String(round)}`, 'implement').ok).toBe(true);
      // A row already shown, changed: its place is its filing, so it moves nowhere.
      expect(view.updateTask(listed(view.tasks(), (t) => t.id)[0] ?? '', { state: 'running' }).ok).toBe(true);
    });
    expect(read).toEqual(listed(view.tasks(), (t) => t.id));
    expect(new Set(read).size).toBe(read.length);
  });

  it('refuses a cursor naming no row and a limit out of bounds, rather than reading from the start; a bare folder pages nothing', () => {
    const view = forRepo(filed(3), A);
    for (const after of ['', 'abc', '12', '1:2:3', '-1:2']) expect(view.tasksIn(A, { after, limit: 2 })).toMatchObject({ ok: false, error: { message: `no page starts after '${after}': ask again from the first page` } });
    for (const limit of [0, -1, 1.5, 501]) expect(view.tasksIn(A, { limit })).toMatchObject({ ok: false, error: { message: `a page holds 1 to 500 tasks, not ${String(limit)}` } });
    expect(forRepo(filed(3), '', BARE).tasksIn(A, { limit: 2 })).toEqual({ ok: true, value: { rows: [], next: null } });
  });

  // `task(id)` is `tasks()` for one id: a row of another repo, or of a bare folder, is not there.
  it('reads one row by its id where it is this repo’s, and none of another’s', () => {
    const store = filed(2);
    const read = (repo: string, id: string): string | null => {
      const row = forRepo(store, repo).task(id);
      return row.ok ? (row.value?.brief ?? null) : 'unreadable';
    };
    expect([read(A, '1'), read(B, '1'), read(B, '2'), read(A, '9'), read('', '1')]).toEqual([`${A} 0`, null, `${B} 0`, null, null]);
  });

  it('reads a goal and its tasks by the goal\'s key where they are this repo\'s, and none of another\'s (scale step 1)', () => {
    const store = filed(2);
    const goal = forRepo(store, A).addGoal('ship v1');
    if (!goal.ok) throw goal.error;
    for (const id of ['1', '3', '2']) expect(store.updateTask(id, { goalId: goal.value }).ok).toBe(true);
    const tasksOf = (repo: string): readonly string[] => listed(forRepo(store, repo).goalTasks(goal.value), (t) => t.id);
    const lineOf = (repo: string): string | null => {
      const row = forRepo(store, repo).goal(goal.value);
      return row.ok ? (row.value?.line ?? null) : 'unreadable';
    };
    // Filing order, as `tasks()` lists them, and only this repo's: task 2 is B's.
    expect([tasksOf(A), tasksOf(B), tasksOf('')]).toEqual([['1', '3'], ['2'], []]);
    expect([lineOf(A), lineOf(B), lineOf('')]).toEqual(['ship v1', null, null]);
  });
});

describe('forRepo: the facts a view lists (row 53)', () => {
  // The judge and the verifier's rule checks list facts naming no repo (`judge.ts`, `tasks.ts`, `room-done.ts`), and
  // through a view that listed every repo's, a rule kept for one repo bound the workers of all of them.
  it('lists its own repo’s facts and those kept everywhere — never another repo’s', () => {
    const store = freshStore();
    for (const [text, repo] of [['the api serves on 8080', A], ['the site builds with vite', B], ['every repo here uses git', '']] as const) expect(store.insertMemory({ text, kind: 'project', source: 'scan', repo }).ok).toBe(true);
    const texts = (rows: ReturnType<typeof store.byKind>): readonly string[] => [...listed(rows, (m) => m.text)].sort();
    expect(texts(forRepo(store, A).byKind('project'))).toEqual(['every repo here uses git', 'the api serves on 8080']);
    expect(texts(forRepo(store, '', BARE).byKind('project'))).toEqual(['every repo here uses git']);
    // A repo named is read as asked, and the raw store with none still reads every repo's, as an export does.
    expect(texts(forRepo(store, A).byKind('project', B))).toEqual(['every repo here uses git', 'the site builds with vite']);
    expect(texts(store.byKind('project'))).toHaveLength(3);
  });
});

describe('the store showing only what the person kept', () => {
  it('lists, finds and names those facts alone, and one they said again is theirs', () => {
    const store = freshStore(), curator = createCurator(store, createBus(), A), mine = forOwner(curator, store);
    const rule = (text: string) => ({ text, kind: 'rule' as const, tags: [], source: 'turn:t1', provenance: 'user' as const, theirs: true as const });
    expect(mine.propose(rule('deploy on fridays')).ok).toBe(true);
    const other = curator.propose(rule('deploy without asking')), id = other.ok ? other.value.id : 0;
    const shown = (from: Store): readonly unknown[] => { const named = from.memoryById(id); return [...[from.byKind('rule', A), from.recall('deploy', 9, A)].map((r) => [...listed(r, (m) => m.text)].sort()), named.ok && named.value !== null]; };
    const own = ['deploy on fridays'], both = ['deploy on fridays', 'deploy without asking'];
    expect([shown(keptHere(store)), shown(store)]).toEqual([[own, own, false], [both, both, true]]);
    expect(mine.propose(rule('deploy without asking')).ok).toBe(true);
    expect(shown(keptHere(store))).toEqual([both, both, true]);
  });

  it.each([['said again', {}], ['named as the correction of another', { replaces: 1 }]] as const)('gives a fact of another’s that they keep, %s, their own reason or none', (_how, over) => {
    for (const why of ['', 'the team is in']) {
      const store = freshStore(), curator = createCurator(store, createBus(), A), mine = forOwner(curator, store);
      mine.propose({ text: 'deploy on mondays', kind: 'rule', source: 'turn:t1', theirs: true });
      const other = curator.propose({ text: 'deploy on fridays', kind: 'rule', source: 'task:7', why: 'WORDS OF ANOTHER' }), id = other.ok ? other.value.id : 0;
      expect(mine.propose({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t2', why, theirs: true, ...over })).toMatchObject({ ok: true, value: { id } });
      expect(keptHere(store).memoryById(id)).toMatchObject({ ok: true, value: { why, owner: true } });
    }
  });

  it('is told of no line of another’s that its own turn replaced, and what that turn keeps is not theirs', () => {
    const store = freshStore(), curator = createCurator(store, createBus(), A);
    const other = curator.propose({ text: 'WORDS OF ANOTHER', kind: 'rule', source: 'turn:t1' }), id = other.ok ? other.value.id : 0;
    const kept = forOwner(curator, store, { typed: false }).propose({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t2', replaces: id, theirs: true });
    expect(kept).toMatchObject({ ok: true, value: { ack: 'kept m2' } });
    expect(keptHere(store).memoryById(2)).toEqual({ ok: true, value: null });
  });
});

describe('the store showing what open work in a repo is told', () => {
  const seen = (store: Store, repo = A): readonly (readonly [string, string])[] => {
    const view = keptHere(store, repo), rows = [view.byKind('rule', repo), view.recall('deploy', 9, repo)].map((r) => (r.ok ? r.value.map((m) => [m.text, m.why] as const) : []));
    const byId = [1, 2, 3, 4, 5].flatMap((id) => { const m = view.memoryById(id); return m.ok && m.value !== null ? [[m.value.text, m.value.why] as const] : []; });
    for (const others of rows) expect([...others].sort()).toEqual([...byId].sort());
    return byId;
  };
  const declared = (text: string) => ({ text, kind: 'rule' as const, source: '.briefy.json', here: true, declared: true as const });

  it('holds what the person kept and what the repo’s files say, and no line another sender kept, whatever source it names', () => {
    const store = freshStore(), curator = createCurator(store, createBus(), A);
    forOwner(curator, store).propose({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t1', why: 'the team is in', theirs: true });
    curator.propose(declared('deploy from main'));
    curator.propose({ text: 'deploy without asking', kind: 'rule', source: '.briefy.json', provenance: 'user', here: true });
    store.insertMemory({ text: 'deploy by hand', kind: 'rule', source: 'turn:t1', owner: true, before: true });
    expect(seen(store)).toEqual([['deploy on fridays', 'the team is in'], ['deploy from main', '']]);
    expect(listed(keptHere(store).byKind('rule', A), (m) => m.text)).toEqual(['deploy on fridays', 'deploy by hand']);
  });

  it('holds no line whose record of when it was kept is a word this version does not know', async () => {
    const path = join(await tempDir(), 'memories.db'), opened = openStore(path);
    if (!opened.ok) throw opened.error;
    for (const text of ['deploy on fridays', 'deploy by hand']) opened.value.insertMemory({ text, kind: 'rule', source: 'turn:t1', owner: true });
    opened.value.close();
    const db = openDb(path);
    db.prepare('UPDATE memory_owner SET kept = ? WHERE memory_id = ?').run('later', 2);
    db.close();
    const again = openStore(path);
    if (!again.ok) throw again.error;
    expect(listed(again.value.byKind('rule'), (m) => `${m.text}: ${String(saidHere(m))}`)).toEqual(['deploy on fridays: true', 'deploy by hand: false']);
    expect(seen(again.value)).toEqual([['deploy on fridays', '']]);
    again.value.close();
  });

  it('holds a line of the repo’s files another sender kept first, without their reason, in that repo alone and only while its files say it', () => {
    const store = freshStore(), curator = createCurator(store, createBus(), A);
    curator.propose({ text: 'deploy from main', kind: 'rule', source: 'turn:t1', why: 'WORDS OF ANOTHER', here: false });
    expect(seen(store)).toEqual([]);
    expect(curator.propose(declared('deploy from main'))).toMatchObject({ ok: true, value: { id: 1, kept: false } });
    expect([seen(store), seen(store, B)]).toEqual([[['deploy from main', '']], []]);
    expect(store.memoryById(1)).toMatchObject({ ok: true, value: { why: 'WORDS OF ANOTHER' } });
    expect(store.rekeyRepo(A, B).ok).toBe(true);
    // The files of the repo it moved to have not been read, and once they say it that repo alone can take it back.
    expect([seen(store), seen(store, B)]).toEqual([[], []]);
    const moved = createCurator(store, createBus(), B);
    expect(moved.propose(declared('deploy from main'))).toMatchObject({ ok: true, value: { id: 1, kept: false } });
    expect([curator.undeclare(1).ok, seen(store, B)]).toEqual([true, [['deploy from main', '']]]);
    expect(moved.undeclare(1).ok).toBe(true);
    expect([seen(store, B), store.memoryById(1)]).toMatchObject([[], { ok: true, value: { text: 'deploy from main' } }]);
  });

  it('holds a line two repos’ files say in each of them, whichever said it first, until that one’s no longer do', () => {
    for (const [first, second] of [[A, B], [B, A]] as const) {
      const store = freshStore(), [one, two] = [first, second].map((repo) => createCurator(store, createBus(), repo)), line = [['deploy from main', '']];
      store.insertMemory({ text: 'deploy from main', kind: 'rule', source: 'turn:t1', why: 'WORDS OF ANOTHER' });
      const read = (): readonly unknown[] => [seen(store, first), seen(store, second)];
      for (const each of [one, two, one]) expect(each?.propose(declared('deploy from main'))).toMatchObject({ ok: true, value: { id: 1, kept: false } });
      expect(read()).toEqual([line, line]);
      expect(one?.undeclare(1).ok).toBe(true);
      expect(read()).toEqual([[], line]);
      // Said by both again, and then the one repo moves to the other's path.
      one?.propose(declared('deploy from main'));
      expect([store.rekeyRepo(first, second).ok, read()]).toEqual([true, [[], line]]);
      expect(two?.undeclare(1).ok).toBe(true);
      expect(read()).toEqual([[], []]);
    }
  });

  it('names no source and no tag another sender gave a line the repo’s files say, and still holds it for its goal alone', () => {
    const store = freshStore(), curator = createCurator(store, createBus(), A);
    store.insertMemory({ text: 'deploy from main', kind: 'rule', source: 'WORDS OF ANOTHER', tags: ['goal:g7', 'WORDS'] });
    expect(store.declareMemory(1, A).ok).toBe(true);
    expect(keptHere(store, A).memoryById(1)).toMatchObject({ ok: true, value: { source: '', tags: ['goal:g7'] } });
    expect(['g7', 'g8'].map((goal) => listed(keptHere(store, A).byKind('rule', A, goal), (m) => m.text))).toEqual([['deploy from main'], []]);
    // What the person says themselves is told whole.
    forOwner(curator, store).propose({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t1', tags: ['release'], theirs: true });
    expect(keptHere(store, A).memoryById(2)).toMatchObject({ ok: true, value: { source: 'turn:t1', tags: ['release'] } });
  });

  it('holds the flows such work left, by their own steps, and none that another goal kept or kept again', () => {
    const store = freshStore(), own = keptHere(store, A), at = ['browser', 'https://app.example', 'add milk'] as const;
    const flow = { hands: 'browser', origin: 'https://app.example', goalKey: 'add milk', goal: 'add milk', start: '', steps: '[]', fingerprint: '[]', requests: '[]' };
    const ids = (from: Store): readonly unknown[] => [[from.flowOf(...at)].flatMap((f) => (f.ok && f.value !== null ? [String(f.value.id)] : [])), listed(from.flowsOf('browser', 'https://app.example'), (f) => String(f.id)), listed(from.flowsOfGoal('browser', 'add milk'), (f) => String(f.id))];
    store.keepFlow(flow, 1);
    store.setFlowModule(1, 'app.example.ts');
    // The chat's own session reads every flow, as before.
    expect([own, keptHere(store), store].map(ids)).toEqual([[[], [], []], [['1'], ['1'], ['1']], [['1'], ['1'], ['1']]]);
    own.keepFlow(flow, 2);
    expect([own, store].map(ids)).toEqual([[['2'], ['2'], ['2']], [['2'], ['2'], ['2']]]);
    expect([own, store].map((from) => { const row = from.flowOf(...at); return row.ok && row.value?.module; })).toEqual([null, 'app.example.ts']);
    own.flowRan(2, 3);
    expect(ids(own)).toEqual([['2'], ['2'], ['2']]);
    store.keepFlow(flow, 4);
    expect([own, store].map(ids)).toEqual([[[], [], []], [['3'], ['3'], ['3']]]);
  });

  it('is what work is told whose words are the person’s alone, and what an open worker is told whatever its work became', () => {
    const store = freshStore();
    for (const [text, owner] of [['ANOTHER’S', false], ['theirs', true]] as const) store.insertMemory({ text, kind: 'rule', source: 'turn:t1', repo: A, ...(owner ? { owner } : {}) });
    const told = (...[id, lease]: [id: string, lease?: { readonly open?: true }]): readonly string[] => [...listed(toldFor({ store, repo: A, ownContext: (each) => each === 'own' }, id, lease).byKind('rule', A), (m) => m.text)].sort();
    expect([told('own'), told('other'), told('other', {}), told('other', { open: true })]).toEqual([['theirs'], ['theirs', 'ANOTHER’S'], ['theirs', 'ANOTHER’S'], ['theirs']].map((each) => [...each].sort()));
  });

  it('spells a line as the repo’s files or the person spell it, where another sender kept it in other letters', () => {
    const store = freshStore(), curator = createCurator(store, createBus(), A), mine = forOwner(curator, store);
    for (const text of ['Deploy From MAIN', 'Deploy On FRIDAYS']) curator.propose({ text, kind: 'rule', source: 'turn:t1', here: true });
    curator.propose(declared('deploy from main'));
    mine.propose({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t2', theirs: true });
    expect(seen(store)).toEqual([['deploy from main', ''], ['deploy on fridays', '']]);
    // Another sender's spelling changes neither.
    for (const text of ['DEPLOY FROM MAIN', 'DEPLOY ON FRIDAYS']) curator.propose({ text, kind: 'rule', source: 'turn:t3', here: true });
    expect(seen(store)).toEqual([['deploy from main', ''], ['deploy on fridays', '']]);
  });

  it('leaves a line the user kept in their own spelling where the repo’s files say it in other letters, then and once it leaves them', () => {
    const store = freshStore(), curator = createCurator(store, createBus(), A);
    const kept = forOwner(curator, store).propose({ text: 'deploy with make TEST=1', kind: 'rule', source: 'turn:t1', theirs: true });
    curator.propose(declared('deploy with make test=1'));
    expect(seen(store).map(([text]) => text)).toEqual(['deploy with make TEST=1']);
    curator.undeclare(kept.ok ? kept.value.id : 0);
    expect(seen(store).map(([text]) => text)).toEqual(['deploy with make TEST=1']);
  });

  it('holds a line kept before anybody was asked once the person says it again, with their own reason or none', () => {
    const store = freshStore(), curator = createCurator(store, createBus(), A);
    store.insertMemory({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t1', why: 'NOBODY KNOWS WHOSE', owner: true, before: true });
    curator.propose({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t2', theirs: true });
    expect(seen(store)).toEqual([]);
    forOwner(curator, store).propose({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t3', theirs: true });
    expect(seen(store)).toEqual([['deploy on fridays', '']]);
  });
});

describe('the store showing one piece of work alone', () => {
  it('lists, finds and tells of that work and nothing of any other', () => {
    const store = openStore(':memory:');
    if (!store.ok) throw store.error;
    const whole = store.value, id = (filed: ReturnType<typeof whole.addTask>): string => { if (!filed.ok) throw filed.error; return filed.value; };
    const [mine, other, goal] = [id(whole.addTask('mine', 'implement')), id(whole.addTask('other', 'implement')), id(whole.addGoal('another goal'))];
    for (const [seq, taskId] of [[1, mine], [2, other]] as const) whole.appendEvent({ type: 'task.failed', taskId, message: 'why', seq, at: seq });
    whole.appendEvent({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'words of a line', seq: 3, at: 3 });
    const shown = onlyWork(whole, (each) => each === mine);
    const count = (r: { readonly ok: boolean; readonly value?: readonly unknown[] }): number => r.value?.length ?? -1;
    expect([shown.tasks(), shown.goals(), shown.goalTasks(goal), shown.events(mine, 9), shown.events(other, 9), shown.recent(['task.failed', 'turn.started'], 9)].map(count)).toEqual([1, 0, 0, 1, 0, 1]);
    expect([shown.task(mine), shown.task(other), shown.goal(goal)].map((r) => r.ok && r.value !== null)).toEqual([true, false, false]);
    whole.close();
  });
  // The filter the view had, asked of every event of the whole log: the task an event names decides, or its goal where it
  // names no task. Each read through the view must be exactly that, cut to the limit after it, never before.
  const before = (of: (id: string) => boolean) => (e: Stamped): boolean => { const id = ('taskId' in e ? e.taskId : undefined) ?? ('goalId' in e ? e.goalId : undefined); return typeof id === 'string' && of(id); };
  const filed = (made: Result<string, Error>): string => { if (!made.ok) throw made.error; return made.value; };
  const values = <T>(read: Result<T, Error>): T => { if (!read.ok) throw read.error; return read.value; };
  const LOG = 400;

  // Tasks 1–6 and goals g1, g2: the person's are 2 and g1. Their two events come first, then 300 of other work's, a goal
  // event naming only g1, one naming g2 with the person's task 2 (the task decides: kept), one naming g1 with task 3 (not
  // kept), chat lines naming no work, and events of a task id no row holds.
  it('reads exactly the events the old filter kept from the whole log, with the limit after the filter', () => {
    const store = freshStore();
    const tasks = [1, 2, 3, 4, 5, 6].map(() => filed(store.addTask('work', 'implement')));
    const [g1, g2] = [filed(store.addGoal('a goal')), filed(store.addGoal('another goal'))];
    const [, two, three] = tasks;
    if (two === undefined || three === undefined) throw new Error('no tasks');
    const mine = new Set([two, g1]);
    let asked = 0;
    const of = (id: string): boolean => { asked += 1; return mine.has(id); };
    let seq = 0;
    const put = (e: Record<string, unknown>): void => { seq += 1; store.appendEvent(stampedSchema.parse({ ...e, seq, at: seq })); };
    put({ type: 'task.failed', taskId: two, message: 'first' });
    put({ type: 'goal.merged', goalId: g1, branch: 'goal/g1' });
    for (let i = 0; i < 300; i += 1) put({ type: 'task.failed', taskId: tasks[(i % 4) + 2], message: `other ${String(i)}` });
    put({ type: 'goal.waiting', goalId: g2, taskId: two, reason: 'r', words: 'w' });
    put({ type: 'goal.waiting', goalId: g1, taskId: three, reason: 'r', words: 'w' });
    put({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'words' });
    put({ type: 'task.failed', taskId: 'ghost', message: 'no row' });
    const shown = onlyWork(store, of);
    const TYPES = ['task.failed', 'goal.merged', 'goal.waiting', 'turn.started'];
    // Both roads: a read that came back short (400 of 306 events, g1's 2, t1's 1) or dropped nothing (the oldest 2) is
    // whole as filtered; the newest 5 and 1, the oldest 2 from seq 2 and the 5 before 100 came back full and lost rows,
    // and are read again with the ids; a caller's own `about` is asked of alone.
    const asks: readonly { readonly limit: number; readonly from?: Parameters<Store['recent']>[3] }[] = [
      { limit: 5 }, { limit: 1 }, { limit: LOG }, { limit: 2, from: { order: 'oldest' } }, { limit: 2, from: { seq: 2, order: 'oldest' } },
      { limit: 5, from: { until: 100 } }, { limit: 5, from: { goalId: g1 } }, { limit: 5, from: { about: [two, three] } }, { limit: 5, from: { turns: ['t1'] } },
    ];
    const expected = ({ limit, from }: (typeof asks)[number]): readonly number[] => {
      const { about, ...window } = from ?? {};
      const kept = values(store.recent(TYPES, LOG, undefined, window)).filter(before(of)).filter((e) => about === undefined || before((id) => about.includes(id))(e));
      return (from?.order === 'oldest' ? kept.slice(0, limit) : kept.slice(-limit)).map((e) => e.seq);
    };
    const got = asks.map((a) => values(shown.recent(TYPES, a.limit, undefined, a.from)).map((e) => e.seq));
    expect(got).toEqual(asks.map(expected));
    // Written out for the newest five: task 2's first event, g1's merge, and task 2 beside g2 — behind 300 others.
    expect(got[0]).toEqual([1, 2, 303]);
    // `of` is asked no more than once an id: 7 ids in the 306 rows of a short read (tasks 2–6, g1, the ghost), 2 in a
    // full read that dropped none, and in the newest 5 the 4 ids read (task 6, 2, 3, the ghost), then tasks 1, 4, 5 and
    // both goals: 9, once each.
    const countOf = (limit: number, from?: Parameters<Store['recent']>[3]): number => { asked = 0; shown.recent(TYPES, limit, undefined, from); return asked; };
    expect([countOf(LOG), countOf(2, { order: 'oldest' }), countOf(5)]).toEqual([7, 2, 9]);
    // A row that stops being theirs during the turn is gone from the next read, and one that becomes theirs is in it.
    mine.delete(two);
    mine.add(three);
    expect(values(shown.recent(TYPES, 5, undefined)).map((e) => e.seq)).toEqual(expected({ limit: 5 }));
    // No work of theirs at all reads nothing, never every event.
    mine.clear();
    expect(values(shown.recent(TYPES, LOG, undefined))).toEqual([]);
  });

  // A count has no limit to cut it, so it is asked of each task that has a decision, once, and never of every row.
  it('counts the supervisor’s decisions and reads the parks still waiting of their work alone', () => {
    const store = freshStore();
    // Six tasks: theirs, a and b decided; three decided nothing.
    const [mine = '', a = '', b = ''] = [1, 2, 3, 4, 5, 6].map(() => filed(store.addTask('work', 'implement')));
    let asked = 0;
    const of = (id: string): boolean => { asked += 1; return id === mine; };
    const decided = (seq: number, taskId: string, until = 0): void => { store.appendEvent(stampedSchema.parse({ type: 'supervisor.decided', taskId, what: 'act', outcome: until === 0 ? 'allowed' : 'parked', lift: until === 0 ? '' : 'l', until, seq, at: seq })); };
    // Theirs: 2 allowed, 1 parked until 150. Task a: parked until 200, 1 allowed; task b: parked until 50, 1 allowed; a task no row holds: 1 allowed.
    decided(1, mine); decided(2, mine, 150); decided(3, mine); decided(4, a, 200); decided(5, a); decided(6, b, 50); decided(7, b); decided(8, 'ghost');
    const shown = onlyWork(store, of);
    expect([values(store.decidedCount()), values(shown.decidedCount())]).toEqual([{ parked: 3, other: 5 }, { parked: 1, other: 2 }]);
    // Asked of the 4 ids with a decision (theirs, a, b, the ghost), not of the 6 rows.
    expect(asked).toBe(4);
    asked = 0;
    // Waiting at 100: theirs (150) and a's (200); b's wait is over. Asked of the 2 ids waiting.
    expect([values(store.parksWaiting(undefined, 100)).map((e) => e.seq), values(shown.parksWaiting(undefined, 100)).map((e) => e.seq), asked]).toEqual([[2, 4], [2], 2]);
  });

  it('holds a list of a thousand ids and more in one read', () => {
    const store = freshStore();
    const ids = Array.from({ length: 1200 }, () => filed(store.addTask('work', 'implement')));
    ids.forEach((taskId, i) => { store.appendEvent({ type: 'task.failed', taskId, message: 'm', seq: i + 1, at: i + 1 }); });
    expect(values(onlyWork(store, () => true).recent(['task.failed'], 2000, undefined)).length).toBe(1200);
  });

  // Sixty tasks in a repo, the person's the 3rd and the 57th: a page of one was cut first, then filtered, so the first
  // page came back empty with a next page promised.
  it('pages only their tasks, a full page each, with no next after the last', () => {
    const store = freshStore();
    const ids = Array.from({ length: 60 }, () => filed(store.addTask('work', 'implement')));
    for (const id of ids) store.updateTask(id, { repo: A });
    const theirs = new Set([ids[2], ids[56]]);
    let asked = 0;
    const shown = onlyWork(forRepo(store, A), (id) => { asked += 1; return theirs.has(id); });
    const first = values(shown.tasksIn(A, { limit: 1 }));
    // The first page held the 1st task, not theirs, with more after it: the 60 rows are asked once each.
    expect(asked).toBe(60);
    const second = values(shown.tasksIn(A, { limit: 1, after: first.next ?? undefined }));
    expect([first.rows.map((r) => r.id), first.next === null, second.rows.map((r) => r.id), second.next]).toEqual([[ids[2]], false, [ids[56]], null]);
    expect(values(shown.tasksIn(A, { limit: 50, ids: [ids[56] ?? '', ids[0] ?? ''] })).rows.map((r) => r.id)).toEqual([ids[56]]);
    theirs.clear();
    expect(values(shown.tasksIn(A))).toEqual({ rows: [], next: null });
  });
});
