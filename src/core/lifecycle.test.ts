// Production source preconditions and target writes are independent of the runtime adjacency table.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeDone } from '../harness/completion-fixture.js';
import { LIFECYCLE, lifecycleOwnership, type Lifecycle, type LifecycleOwner } from './lifecycle.js';
import { productionMoves } from './lifecycle-fixture.js';
import { openDb, type Db } from '../memory/db.js';
import { seedStore } from '../memory/fixture.js';
import { goalStore } from '../memory/store-goals.js';
import { prStore, shownPrs } from '../memory/store-prs.js';
import { taskStore, type TaskStore } from '../memory/store-tasks.js';
import { prsResult } from './rpc.js';
import { tempDir } from '../workers/fixture.js';
import type { Result } from './result.js';
import { err, ok } from './result.js';
import { createCurator } from '../memory/curator.js';
import { announce, pausedOutcome } from '../harness/legs.js';
import { resumeTaskRow } from '../harness/task-stop.js';
import { queuedAgain } from '../harness/goal-waits.js';
import { failedAnswer } from '../harness/worker-answer.js';
import { goalTasksMerged } from '../harness/goal-tasks.js';
import { blockBehind } from '../harness/goal-block.js';
import { markMerged } from '../harness/landed.js';
import { removeRow } from '../harness/crew.js';
import { carriedOn, type Target } from '../harness/room-carry.js';
import { roomOpened } from '../harness/rooms-api.js';
import { endLeftShortJobs } from '../harness/review-session.js';
import { answerLease } from '../harness/model-fixture.js';
import { emptyReport } from '../workers/report.js';
import { createBus, type PendingEvent, type Stamped } from './events.js';
import { transact } from '../memory/db.js';
import { eventLog } from '../memory/store-events.js';
import { rowEventStore, type CompletionPolicy, type RowWrite } from '../memory/store-transitions.js';
import { openStore, taskIn } from '../memory/store.js';
import type { CompletionRef } from './completion.js';
import { fakeCompletion } from '../harness/completion-fixture.js';
import { BY_A_RESTART } from './words.js';
import { ownedTaskRun, taskOwnership } from '../harness/work-owner.js';
import { afterRestart } from '../harness/restart.js';
import { createAsker } from '../harness/ask.js';
import { forRepo } from '../memory/store-repo.js';
import { createSemaphore } from './semaphore.js';

// Read actual production writes and their store-enforced source preconditions. No second graph lives in this test.
const PRODUCTION = productionMoves();
const kinds = ['task', 'goal', 'pr'] as const;
const unknownStates = ['', 'future-state', 'toString', '__proto__'];
// Historical row fixtures, independent of both the table and the source-site declarations.
const taskStates = ['queued', 'running', 'verifying', 'paused', 'blocked', 'done', 'failed', 'dropped', 'merged'];
const statesOf = (kind: Lifecycle): readonly string[] => [...new Set(PRODUCTION.filter((p) => p.kind === kind).flatMap((p) => [...p.from, ...p.to]))];
const targets = (kind: Lifecycle, state: string): readonly string[] => [...new Set(PRODUCTION
  .filter((p) => p.kind === kind && p.from.includes(state)).flatMap((p) => p.to))].filter((to) => to !== state);
const valueOf = <T>(r: Result<T, Error>): T => { if (!r.ok) throw r.error; return r.value; };
const expectCommittedTask = (store: TaskStore): void => {
  expect(valueOf(store.tasks())[0]).toMatchObject({ state: 'done', summary: 'committed' });
  expect(valueOf(store.taskCounts('/r'))).toMatchObject([{ state: 'done', n: 1 }]);
  expect(valueOf(store.taskOutcomes('/r')).get('dry-run')).toEqual({ done: 1, failed: 0 });
};
const database = async (): Promise<Db> => {
  const path = join(await tempDir(), 'lifecycle.sqlite');
  seedStore([], path).close();
  return openDb(path);
};

/** Raw SQL represents already recorded history, independently of the very guards under test. */
const insert = (db: Db, kind: Lifecycle, id: string, state: string): void => {
  const sql = {
    task: 'INSERT INTO tasks (id, at, updated_at, brief, state) VALUES (?, 1, 1, ?, ?)',
    goal: 'INSERT INTO goals (id, at, updated_at, line, state) VALUES (?, 1, 1, ?, ?)',
    pr: 'INSERT INTO prs (work_id, repo, state) VALUES (?, ?, ?)',
  };
  db.prepare(sql[kind]).run(id, 'kept', state);
};
const stores = (db: Db) => {
  const tasks = taskStore(db), goals = goalStore(db), prs = prStore(db);
  return {
    task: { read: (id: string) => valueOf(tasks.task(id)), write: (id: string, state?: string, fromStates?: readonly string[]) => tasks.updateTask(id, { ...(state === undefined ? {} : { state }), ...(fromStates === undefined ? {} : { fromStates }), summary: 'metadata' }) },
    goal: { read: (id: string) => valueOf(goals.goal(id)), write: (id: string, state?: string, fromStates?: readonly string[]) => goals.updateGoal(id, { ...(state === undefined ? {} : { state }), ...(fromStates === undefined ? {} : { fromStates }), summary: 'metadata' }) },
    pr: { read: (id: string) => valueOf(prs.prOf(id)), write: (id: string, state?: string, fromStates?: readonly string[]) => prs.keepPr(id, { ...(state === undefined ? {} : { state }), ...(fromStates === undefined ? {} : { fromStates }), readError: 'metadata' }) },
  };
};

const ownerlessTask = async (state: string) => {
  const path = join(await tempDir(), 'ownerless.sqlite');
  const store = seedStore([], path), db = openDb(path);
  insert(db, 'task', '1', state);
  // A production metadata write refreshes the store's listing cache after the historical SQL fixture.
  valueOf(store.updateTask('1', { report: 'recorded work', branch: 'kept-branch' }));
  const bus = createBus(), seen: Stamped[] = [];
  bus.subscribe((event) => seen.push(event));
  return { path, store, db, bus, seen };
};

const missingOwners = [
  ...['paused', 'blocked', 'queued'].map((state) => ({ state, parent: null, parentState: '' })),
  ...(['goal', 'task'] as const).flatMap((parent) => ['done', 'failed', 'dropped', 'merged', 'future-state']
    .flatMap((parentState) => ['queued', 'blocked'].map((state) => ({ state, parent, parentState })))),
  { state: 'blocked', parent: 'room', parentState: '' },
];

const expectParentDiagnostics = (events: readonly Stamped[], parent: string | null, state: string): void => {
  expect(events).toHaveLength(Number(parent === 'goal' && state === 'future-state'));
  for (const event of events) expect(event).toMatchObject({
    type: 'task.alert', taskId: 'parent', kind: 'declared',
    detail: 'could not save work state: invalid recorded goal state: future-state',
  });
};

const expectRepairAction = (parent: string | null, parentState: string, action: string): void => {
  if (parent === 'goal' && parentState === 'dropped') {
    expect(action).toBe('not started — ownership repaired — task #1 is not resumed: goal parent was dropped — it takes no new work; file this on its own');
  } else expect(action).toContain('/resume 1');
};

describe('the authoritative persisted lifecycles', () => {
  it('requires exactly one named owner for every unfinished table state read from the store', async () => {
    const db = await database();
    const all = stores(db);
    const finished = { task: ['done', 'failed', 'dropped', 'merged'], goal: ['done', 'failed', 'dropped', 'merged'], pr: ['merged', 'closed', 'stopped'] };
    const owners: readonly LifecycleOwner[] = [
      { kind: 'worker', key: 'primary-1', reason: 'executing the request' },
      { kind: 'card', key: 'question-1', reason: 'waiting for plan approval' },
      { kind: 'queue', key: 'slot-1', reason: 'waiting for the repo worker limit' },
      { kind: 'blocker', key: 'owner-hold', reason: 'paused by you; /resume to continue' },
    ];
    const rows = kinds.flatMap((kind) => Object.keys(LIFECYCLE[kind].moves).map((state) => ({ kind, state })));
    try {
      for (const { kind, state } of rows) {
        const id = `${kind}:${state}`;
        insert(db, kind, id, state);
        const row = all[kind].read(id);
        if (row === null) throw new Error('missing lifecycle fixture');
        const expected = finished[kind].includes(state)
          ? { empty: 'finished', one: 'finished', many: 'finished', count: 0 }
          : { empty: 'ownerless', one: 'owned', many: 'multiple', count: 1 };
        expect(lifecycleOwnership(kind, row.state, []).status, id).toBe(expected.empty);
        for (const owner of owners) {
          const inspected = lifecycleOwnership(kind, row.state, [owner]);
          expect(inspected.status, id).toBe(expected.one);
          expect(inspected.owners, id).toHaveLength(expected.count);
          expect(lifecycleOwnership(kind, row.state, [owner, owner]).status, id).toBe(expected.many);
          expect(lifecycleOwnership(kind, row.state, [{ ...owner, reason: ' ' }]).status, id).toBe(expected.empty);
          expect(lifecycleOwnership(kind, row.state, [{ ...owner, key: '' }]).status, id).toBe(expected.empty);
        }
      }
      for (const kind of kinds) expect(lifecycleOwnership(kind, 'future-state', owners).status).toBe('unknown');
    } finally { db.close(); }
  });

  it('derives a task owner from the primary run, pending card, queue reason or recorded blocker across store views', async () => {
    const store = seedStore([]);
    const bus = createBus(), asker = createAsker(bus);
    const slots = createSemaphore({ all: () => 1, here: () => 1 });
    await slots.take('occupier', 'isolated');
    const id = valueOf(store.addTask('isolated ownership evidence', 'investigate'));
    const current = () => { const row = taskIn(store, id); if (row === undefined) throw new Error('missing task'); return row; };
    const held = Promise.withResolvers<undefined>();
    const run = ownedTaskRun(store, id, 'busy', async () => { await held.promise; return ok('done'); });
    let queued: Promise<void> | undefined;
    try {
      expect(taskOwnership(forRepo(store, ''), current()).owners.map((o) => o.kind)).toEqual(['worker']);
      expect(await ownedTaskRun(forRepo(store, ''), id, 'busy', () => Promise.resolve(ok('duplicate')))).toEqual(err('busy'));
      const card = asker.ask('Approve this fake plan?', ['Yes'], { taskId: id, kind: 'plan' });
      expect(taskOwnership(store, current(), { asker }).owners.map((o) => o.kind)).toEqual(['card']);
      queued = slots.take(id, 'isolated');
      expect(taskOwnership(store, current(), { slots }).status).toBe('ownerless');
      expect(store.updateTask(id, { lastAction: 'waiting for one worker slot' }).ok).toBe(true);
      expect(taskOwnership(store, current(), { asker, slots }).status).toBe('multiple');
      const question = asker.pending()[0];
      if (question === undefined) throw new Error('missing fake card');
      asker.answer(question.questionId, 'Yes'); await card;
      expect(taskOwnership(store, current(), { slots }).owners.map((o) => o.kind)).toEqual(['queue']);
      slots.release('isolated', 'occupier'); await queued; slots.release('isolated', id);
      held.resolve(undefined); await run;
      expect(taskOwnership(store, current()).status).toBe('ownerless');
      expect(store.updateTask(id, { state: 'paused', summary: 'paused by you; /resume to continue' }).ok).toBe(true);
      expect(taskOwnership(store, current()).owners).toEqual([{ kind: 'blocker', key: id, reason: 'paused by you; /resume to continue' }]);
    } finally { slots.release('isolated', 'occupier'); await queued; slots.release('isolated', id); held.resolve(undefined); asker.denyAll(); await run; store.close(); }
  });

  it.each(missingOwners)('re-owns an ownerless $state row with parent $parent $parentState visibly at boot', async ({ state, parent, parentState }) => {
    const { path, store, db, bus, seen } = await ownerlessTask(state);
    if (parent === 'goal' || parent === 'task') insert(db, parent, 'parent', parentState);
    expect(store.updateTask('1', {
      goalId: parent === 'goal' ? 'parent' : 'g404',
      reviewOf: parent === 'task' ? 'parent' : null,
      room: parent === 'room' ? 'stale-session' : '',
      workerId: state === 'queued' ? null : 'dead-worker',
    }).ok).toBe(true);
    insert(db, 'task', '2', 'paused');
    expect(store.updateTask('2', { summary: 'paused by you; /resume to continue' }).ok).toBe(true);
    const ownerHold = store.task('2');
    const before = valueOf(store.task('1'));
    if (before === null) throw new Error('missing task');
    const parentRow = () => parent === 'goal' ? store.goal('parent') : store.task('parent');
    const parentBefore = parentRow();
    try {
      expect(taskOwnership(store, before).status).toBe('ownerless');
      const restarted = afterRestart(store, bus, '/isolated', undefined);
      expect(restarted.refiled).not.toContain('1');
      const repaired = valueOf(store.task('1'));
      if (repaired === null) throw new Error('lost task');
      expect(taskOwnership(store, repaired).owners).toEqual([{ kind: 'blocker', key: '1', reason: repaired.lastAction }]);
      expect(repaired).toEqual({ ...before, lastAction: repaired.lastAction, updatedAt: repaired.updatedAt });
      expect(parentRow()).toEqual(parentBefore);
      expectRepairAction(parent, parentState, repaired.lastAction);
      expect(store.task('2')).toEqual(ownerHold);
      expect(seen.filter((e) => e.type === 'task.alert' && e.detail.includes('ownership repaired'))).toMatchObject([
        { detail: repaired.lastAction, why: repaired.lastAction },
      ]);
      const reopened = valueOf(openStore(path));
      try { expect(reopened.task('1')).toEqual(store.task('1')); } finally { reopened.close(); }
      const count = seen.length;
      afterRestart(store, bus, '/isolated', undefined);
      // Unknown parents are diagnosed on every boot; the child's ownership repair must stay idempotent.
      expectParentDiagnostics(seen.slice(count), parent, parentState);
      expect(store.task('1')).toEqual({ ok: true, value: repaired });
      expect(store.task('2')).toEqual(ownerHold);
      expect(parentRow()).toEqual(parentBefore);
    } finally { db.close(); store.close(); }
  });

  it.each(['goal', 'task'] as const)('keeps unfinished %s parents eligible for their existing handoff', async (parent) => {
    const { store, db } = await ownerlessTask('blocked');
    try {
      for (const state of LIFECYCLE[parent].unfinished) {
        insert(db, parent, state, state);
        valueOf(store.updateTask('1', parent === 'goal' ? { goalId: state } : { reviewOf: state }));
        const row = valueOf(store.task('1'));
        if (row === null) throw new Error('lost child');
        expect(taskOwnership(store, row)).toEqual({
          status: 'owned',
          owners: [{ kind: 'blocker', key: '1', reason: parent === 'goal' ? `waiting on planned work ${state}` : `waiting on review #${state}` }],
        });
      }
    } finally { db.close(); store.close(); }
  });

  it('keeps an ownerless row and its event history unchanged when boot cannot save its new blocker', async () => {
    const { store, db, bus, seen } = await ownerlessTask('blocked');
    const before = store.task('1');
    db.exec("CREATE TRIGGER refuse_owner BEFORE INSERT ON events WHEN NEW.type = 'task.alert' BEGIN SELECT RAISE(ABORT, 'ownership save refused'); END");
    try {
      afterRestart(store, bus, '/isolated', undefined);
      expect(store.task('1')).toEqual(before);
      expect(valueOf(store.events('1', 20))).toEqual([]);
      expect(seen.some((event) => event.type === 'task.alert' && event.detail.includes('ownership repaired'))).toBe(false);
      expect(seen.some((event) => event.type === 'task.alert' && event.detail.includes('ownership save refused'))).toBe(true);
    } finally { db.close(); store.close(); }
  });

  it('exercises production operations across historical rows independently of their declared source lists', async () => {
    const path = join(await tempDir(), 'operations.sqlite');
    const store = seedStore([], path);
    const db = openDb(path);
    const bus = createBus();
    const heard: Stamped[] = [];
    bus.subscribe((event) => heard.push(event));
    const context = { store, bus, curator: createCurator(store, bus), repo: await tempDir() };
    const lease = answerLease(async function* () { yield await Promise.resolve({ type: 'output', output: emptyReport() }); });
    const cli = { file: '/fake', version: '1', note: '' };
    const to: Target = { adapter: lease.adapter, cli, door: { ready: () => Promise.resolve(ok(cli)), open: () => { throw new Error('no real work'); } } };
    type Operation = { readonly run: (id: string) => unknown; readonly from: readonly string[]; readonly to: string; readonly metadata?: readonly string[]; readonly summary?: string };
    const current = (id: string) => { const row = taskIn(store, id); if (row === undefined) throw new Error('missing historical row'); return row; };
    const active = ['queued', 'running', 'verifying'];
    const receipts = new Map<string, CompletionRef>();
    const operations: Readonly<Record<string, Operation>> = {
      failure: { run: (id) => { announce(context, id, err('fake failure'), 'fake'); }, from: active, to: 'failed' },
      ownerStop: { run: (id) => { announce({ ...context, ownerStop: true }, id, err('killed by you'), ''); }, from: [...active, 'paused', 'blocked'], to: 'failed' },
      completion: { run: (id) => {
        const completion = receipts.get(id);
        if (completion === undefined) throw new Error('missing synthetic completion evidence');
        announce({ ...context, completion }, id, ok(emptyReport()), 'fake');
      }, from: active, to: 'done' },
      pause: { run: (id) => { announce(context, id, err(pausedOutcome('by you')), 'fake'); }, from: active, to: 'paused' },
      answerFailure: { run: (id) => failedAnswer(context, id, 'fake failure'), from: active, to: 'failed' },
      explicitResume: { run: (id) => resumeTaskRow(context, id), from: taskStates, to: 'queued' },
      filedResume: { run: (id) => { queuedAgain(context, id); }, from: ['queued', 'paused'], to: 'queued' },
      goalMember: { run: (id) => goalTasksMerged({ ...store, tasks: () => ok([current(id)]) }, () => Promise.resolve(ok('')), '/isolated', { id: 'g1', branch: 'goal' }), from: ['done'], to: 'merged' },
      dependency: { run: (id) => { blockBehind(context, current(id), [], 'wait'); }, from: ['queued', 'blocked'], to: 'blocked' },
      localMerge: { run: (id) => {
        const before = current(id).state;
        const saved = markMerged(context, { id, kind: 'task', branch: 'fake' }, { sha: 'fake', into: '', files: [], auto: false });
        // Work no worker is on lands whatever its row ended as (`landed.ts AT_REST`).
        expect(saved.ok, `local merge result from ${before}`).toBe(['done', 'failed', 'paused', 'blocked', 'merged'].includes(before));
      }, from: ['done', 'failed', 'paused', 'blocked'], to: 'merged' },
      closeRoom: { run: (id) => removeRow(context, id), from: ['queued', 'running', 'verifying', 'paused', 'blocked'], to: 'failed', metadata: ['done', 'dropped', 'failed', 'merged'] },
      // The fixture is a daemon restart's pause, so it is interrupted work too.
      shortJobEnd: { run: (id) => { endLeftShortJobs({ ...store, tasks: () => ok([{ ...current(id), brief: 'kept\n\nThis is a short reviewer job. Read only the supplied evidence.' }]) }, bus); }, from: [...active, 'paused', 'blocked'], to: 'failed', summary: pausedOutcome(BY_A_RESTART) },
      openRoom: { run: (id) => roomOpened(context, { taskId: id, lease, row: current(id), cli }), from: ['queued'], to: 'running' },
      carryRoom: { run: (id) => carriedOn(context, lease, { row: current(id), first: undefined, to }), from: ['running', 'done'], to: 'running' },
    };
    const attempts = Object.entries(operations).flatMap(([name, operation]) => taskStates.map((state) => ({ name, operation, state })));
    try {
      expect(Object.keys(LIFECYCLE.task.moves).sort()).toEqual(taskStates.toSorted());
      for (const { name, operation, state } of attempts) {
        const id = `${name}:${state}`;
        insert(db, 'task', id, state);
        expect(store.updateTask(id, { goalId: 'g1', room: 'fake-room', branch: 'fake', repo: context.repo, summary: operation.summary ?? 'kept metadata' }).ok).toBe(true);
        if (name === 'completion') receipts.set(id, fakeCompletion(store, id, emptyReport(), { id: 'fake' }));
        const before = current(id), news = heard.length;
        await operation.run(id);
        expect(current(id).state, `${name} from ${state}`).toBe(operation.from.includes(state) ? operation.to : state);
        expect(current(id).brief).toBe('kept');
        if (operation.metadata?.includes(state)) expect(current(id).dismissedAt).toBeGreaterThan(0);
        if (!operation.from.includes(state) && !operation.metadata?.includes(state)) {
          expect(current(id), `${name} preserves ${state}`).toEqual(before);
          expect(heard.slice(news).filter((event) => event.type !== 'task.alert' || event.kind !== 'declared'), `${name} refuses lifecycle and waiting news from ${state}`).toEqual([]);
        }
      }
    } finally { db.close(); store.close(); }
  });

  it('contains exactly the states and moves discovered at production write sites', async () => {
    expect(Object.keys(LIFECYCLE).sort()).toEqual([...kinds].sort());
    const db = await database();
    try {
      for (const kind of kinds) {
        const table = { task: 'tasks', goal: 'goals', pr: 'prs' }[kind];
        const column = db.prepare(`PRAGMA table_info(${table})`).all().find((c) => c['name'] === 'state');
        expect(column?.['dflt_value']).toBe(`'${LIFECYCLE[kind].initial}'`);
        expect(Object.keys(LIFECYCLE[kind].moves).sort()).toEqual(statesOf(kind).toSorted());
        const actual: Readonly<Record<string, readonly string[]>> = LIFECYCLE[kind].moves;
        for (const state of statesOf(kind)) expect([...(actual[state] ?? [])].sort(), `${kind}:${state}`).toEqual([...targets(kind, state)].sort());
      }
    } finally { db.close(); }
  });

  it('enforces every discovered production precondition at the persisted row, including stale callers', async () => {
    const db = await database();
    const all = stores(db);
    try {
      const pairs = PRODUCTION.flatMap((move, index) => statesOf(move.kind).flatMap((from) => move.to.map((to) => ({ move, from, to, id: `${String(index)}:${from}:${to}` }))));
      for (const { move, from, to, id } of pairs) {
        insert(db, move.kind, id, from);
        const store = all[move.kind], before = store.read(id);
        const saved = store.write(id, to, move.from);
        expect(saved.ok, `${move.source}: ${from}->${to}`).toBe(move.from.includes(from));
        if (!saved.ok) expect(store.read(id)).toEqual(before);
      }
    } finally { db.close(); }
  });

  it.each(kinds)('%s store permits exactly production moves and metadata patches, including intentional reopenings', async (kind) => {
    const db = await database();
    const states = statesOf(kind);
    const pairs = states.flatMap((from) => [...states, ...unknownStates].map((to) => ({ from, to, id: `${from}:${to}` })));
    for (const p of pairs) insert(db, kind, p.id, p.from);
    let readingBeforeWrite = true;
    let preflightReads = 0;
    const observed: Db = { ...db, prepare: (sql) => {
      const statement = db.prepare(sql);
      return {
        ...statement,
        get: (...params) => { if (readingBeforeWrite) preflightReads += 1; return statement.get(...params); },
        run: (...params) => { readingBeforeWrite = false; return statement.run(...params); },
      };
    } };
    const store = stores(observed)[kind];
    try {
      for (const { id, from, to } of pairs) {
        const before = store.read(id);
        const allowed = to === from || targets(kind, from).includes(to);
        readingBeforeWrite = true;
        preflightReads = 0;
        const result = store.write(id, to);
        expect(result.ok, `${kind}:${from}->${to}`).toBe(allowed);
        if (allowed) expect(preflightReads, `${kind}:${from}->${to} has no synchronous guard read`).toBe(0);
        if (!allowed) expect(store.read(id)).toEqual(before);
        else expect(store.read(id)).toMatchObject({ state: to, ...(kind === 'pr' ? { readError: 'metadata' } : { summary: 'metadata' }) });
        readingBeforeWrite = true;
        preflightReads = 0;
        expect(store.write(id).ok, `${kind}:${from} metadata`).toBe(true);
        expect(preflightReads, `${kind}:${from} metadata has no synchronous guard read`).toBe(0);
        expect(store.read(id)?.state).toBe(allowed ? to : from);
      }
    } finally { db.close(); }
  });

  it.each(kinds)('%s keeps invalid recorded values through reads and metadata writes, and refuses to silently repair them', async (kind) => {
    const db = await database();
    for (const state of unknownStates) insert(db, kind, state, state);
    const store = stores(db)[kind];
    try {
      for (const state of unknownStates) {
        expect(store.read(state)?.state).toBe(state);
        expect(store.write(state).ok).toBe(true);
        const before = store.read(state);
        expect(store.write(state, LIFECYCLE[kind].initial).ok).toBe(false);
        expect(store.write(state, state).ok).toBe(false);
        expect(store.read(state)).toEqual(before);
      }
      if (kind === 'pr') {
        const shown = valueOf(shownPrs(prStore(db), 'kept'));
        expect(prsResult.parse(shown).map((r) => r.state).sort()).toEqual([...unknownStates].sort());
      }
    } finally { db.close(); }
  });

  it('rejects malformed runtime states before creating or changing rows', async () => {
    const db = await database();
    insert(db, 'task', 't', 'queued');
    insert(db, 'goal', 'g', 'planning');
    const task = taskStore(db), goal = goalStore(db), pr = prStore(db);
    try {
      for (const state of [null, false, 1, {}, [], ...unknownStates]) {
        // These writes deliberately cross the typed boundary as an untyped caller would.
        const patch = { state: '' };
        Reflect.set(patch, 'state', state);
        expect(task.updateTask('t', patch).ok).toBe(false);
        expect(goal.updateGoal('g', patch).ok).toBe(false);
        expect(pr.keepPr('new', patch).ok).toBe(false);
        expect(valueOf(pr.prOf('new'))).toBeNull();
      }
      expect(pr.keepPr('new', { state: 'open', fromStates: ['closed'] })).toMatchObject({
        ok: false, error: { message: 'invalid pr source state: open -> open' },
      });
      expect(valueOf(pr.prOf('new'))).toBeNull();
    } finally { db.close(); }
  });

  it('publishes committed task rows once and discards rolled-back row news and retained contributions', async () => {
    const db = await database();
    insert(db, 'task', 't', 'running');
    const store = taskStore(db);
    const heard: string[] = [];
    store.onRow((_id, row) => { heard.push(row?.state ?? 'removed'); });
    const unpublished = (): void => {
      expect(valueOf(store.tasks())[0]?.state).toBe('running');
      expect(heard).toEqual([]);
    };
    try {
      expect(() => transact(db, () => {
        valueOf(store.updateTask('t', { state: 'failed' }));
        valueOf(store.ensureTask('new', 'uncommitted', 'implement'));
        valueOf(store.deleteTask('t'));
        unpublished();
        throw new Error('discard ordinary writes');
      })).toThrow('discard ordinary writes');
      expect(valueOf(store.task('t'))?.state).toBe('running');
      expect(valueOf(store.task('new'))).toBeNull();
      expect(heard).toEqual([]);
      db.exec('BEGIN');
      const discarded = valueOf(store.updateTaskDeferred('t', { state: 'failed', summary: 'rolled back', adapter: 'dry-run', repo: '/r' }));
      expect(valueOf(store.task('t'))?.state).toBe('failed');
      unpublished();
      db.exec('ROLLBACK');
      expect(typeof discarded).toBe('function');
      expect(valueOf(store.task('t'))?.state).toBe('running');
      expect(valueOf(store.taskOutcomes('/r')).size).toBe(0);
      db.exec('BEGIN');
      const publish = valueOf(store.updateTaskDeferred('t', { state: 'done', summary: 'committed', repo: '/r', adapter: 'dry-run' }));
      expect(heard).toEqual([]);
      db.exec('COMMIT');
      publish(); publish();
      expect(heard).toEqual(['done']);
      expectCommittedTask(store);
      const before = valueOf(store.task('t'));
      expect(store.updateTaskDeferred('t', { state: 'verifying', summary: 'must not leak' }).ok).toBe(false);
      expect(valueOf(store.task('t'))).toEqual(before);
      expect(heard).toEqual(['done']);
    } finally { db.close(); }
  });
});

/** Use the production stores and counter on one connection, so triggers can fail the actual row/event saves. */
const atomicStores = (db: Db, policy?: CompletionPolicy) => {
  const tasks = taskStore(db), goals = goalStore(db), prs = prStore(db);
  const insertEvent = db.prepare('INSERT INTO events (seq, at, type, body) VALUES (?, ?, ?, ?)');
  const events = eventLog(db, (e) => { insertEvent.run(e.seq, e.at, e.type, JSON.stringify(e)); }, () => false);
  const stores = { ...tasks, ...goals, ...prs, ...events };
  return { ...stores, ...rowEventStore(db, stores, policy) };
};
const runningStores = (db: Db) => {
  insert(db, 'task', 't', 'running');
  insert(db, 'goal', 'g', 'running');
  return atomicStores(db);
};
const recordChanges = (store: Pick<TaskStore, 'onRow'>) => {
  const heard: unknown[] = [];
  store.onRow((_id, row) => { heard.push(row); });
  return { heard, publish: (e: Stamped): void => { heard.push(e); } };
};
const completedWrite = (kind: Lifecycle): RowWrite => {
  if (kind === 'task') return { kind, id: 't', expectedState: 'running', patch: { state: 'done', repo: '/r', adapter: 'dry-run', summary: 'committed' } };
  if (kind === 'goal') return { kind, id: 'g', expectedState: 'running', patch: { state: 'done', summary: 'committed' } };
  return { kind, id: 'p', expectedState: 'open', patch: { state: 'merged', seen: ['committed'] } };
};
const milestone: PendingEvent = { type: 'chat.cleared', repo: '/r', at: 1 };
const FAILURES = ['guard', 'source', 'stale', 'policy', 'row', 'event', 'commit', 'outer rollback'] as const;
const cases = kinds.flatMap((kind) => [false, true].flatMap((seeded) => FAILURES.map((failure) => ({ kind, seeded, failure }))));
const ids = { task: 't', goal: 'g', pr: 'p' };
const tables = { task: 'tasks', goal: 'goals', pr: 'prs' };
const failWrite = (failure: typeof FAILURES[number], o: { readonly store: ReturnType<typeof atomicStores>; readonly db: Db; readonly write: RowWrite; readonly publish: (e: Stamped) => void; readonly beforeCommit: () => void }): void => {
  const { store, db, write, publish, beforeCommit } = o;
  if (failure === 'outer rollback') {
    expect(() => transact(db, () => {
      expect(store.writeRowEvent(write, milestone, publish).ok).toBe(true);
      beforeCommit();
      throw new Error('outer rollback');
    })).toThrow('outer rollback');
    return;
  }
  const ask = failure === 'guard' ? { ...write, patch: { state: 'future-state' } }
    : failure === 'source' ? { ...write, patch: { state: write.kind === 'pr' ? 'merged' : 'done', fromStates: ['wrong source'] } }
    : failure === 'stale' ? { ...write, expectedState: 'stale' } : write;
  expect(store.checkRowEvent(ask, milestone).ok).toBe(!['guard', 'source', 'stale', 'policy'].includes(failure));
  expect(store.writeRowEvent(ask, milestone, publish).ok, failure).toBe(false);
};

describe('a guarded row and its sequenced event', () => {
  it.each(cases)('$kind / $failure / seeded=$seeded preserves rows, caches, counters and notifications', async ({ kind, failure, seeded }) => {
    const raw = await database();
    let refuseCommit = false;
    const db: Db = { ...raw, exec: (sql) => {
      if (refuseCommit && sql === 'COMMIT') throw new Error('commit refused');
      raw.exec(sql);
    } };
    insert(db, kind, ids[kind], kind === 'pr' ? 'open' : 'running');
    let refusePolicy = failure === 'policy';
    const store = atomicStores(db, () => refusePolicy ? err(new Error('completion refused')) : ok(undefined));
    const { heard, publish } = recordChanges(store);
    const retained = () => valueOf(store.tasks()).map((row) => ({ ...row }));
    const snapshot = () => ({
      rows: [store.task('t'), store.goal('g'), store.prOf('p')],
      tasks: retained(), page: store.tasksIn('/r'), goals: store.goalTasks('g'),
      counts: store.taskCounts('/r'), outcomes: [...valueOf(store.taskOutcomes('/r'))],
      counter: db.prepare('SELECT * FROM upkeep ORDER BY name').all(),
      seq: store.lastSeq(), events: db.prepare('SELECT * FROM events').all(),
    });
    const write = completedWrite(kind);
    try {
      if (seeded) expect(store.nextSeq(milestone)).toBe(1);
      const kept = snapshot();
      expect(store.checkRowEvent(write, milestone).ok).toBe(!refusePolicy);
      expect(snapshot()).toEqual(kept);
      expect(heard).toEqual([]);
      refuseCommit = failure === 'commit';
      if (failure === 'row' || failure === 'event') db.exec(`CREATE TEMP TRIGGER refuse_save BEFORE ${failure === 'row' ? `UPDATE ON ${tables[kind]}` : 'INSERT ON events'} BEGIN SELECT RAISE(ABORT, 'save refused'); END`);
      failWrite(failure, { store, db, write, publish, beforeCommit: () => {
        expect(heard).toEqual([]);
        expect(retained()).toEqual(kept.tasks);
      } });
      refuseCommit = false;
      if (failure === 'row' || failure === 'event') db.exec('DROP TRIGGER refuse_save');
      expect(snapshot()).toEqual(kept);
      expect(heard).toEqual([]);
      refusePolicy = false;
      const committed = valueOf(store.writeRowEvent(write, milestone, publish));
      expect(committed.seq).toBe(Number(seeded) + 1);
      expect(store.lastSeq()).toBe(committed.seq);
      expect(heard).toHaveLength(1 + Number(kind === 'task'));
      expect(heard.at(-1)).toEqual(committed);
      if (kind === 'task') expectCommittedTask(store);
    } finally { db.close(); }
  });

  it('rolls back a newly inserted PR, rejects missing work and live events, and nests successful changes until commit', async () => {
    const db = await database();
    const store = runningStores(db);
    const bus = createBus();
    const heard: Stamped[] = [];
    bus.forRepo('/r').subscribe((e) => { heard.push(e); });
    const rows: string[] = [];
    store.onRow((_id, row) => { rows.push(row?.state ?? 'removed'); });
    try {
      for (const kind of ['task', 'goal'] as const) {
        expect(store.writeRowEvent({ kind, id: 'missing', patch: { state: 'running' } }, milestone, bus.inject).ok).toBe(false);
      }
      expect(store.writeRowEvent(completedWrite('task'), { type: 'turn.thinking', turnId: 'x', tokens: 1, ended: false, at: 1 }, bus.inject).ok).toBe(false);
      db.exec("CREATE TEMP TRIGGER refuse_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'event refused'); END");
      expect(store.writeRowEvent({ kind: 'pr', id: 'new', patch: { repo: '/r' } }, milestone, bus.inject).ok).toBe(false);
      expect(valueOf(store.prOf('new'))).toBeNull();
      db.exec('DROP TRIGGER refuse_event');
      transact(db, () => {
        valueOf(store.writeRowEvent(completedWrite('task'), milestone, bus.inject));
        // A nested failure can be handled without throwing away earlier successful work.
        expect(store.writeRowEvent({ kind: 'goal', id: 'g', patch: { state: 'invalid' } }, milestone, bus.inject).ok).toBe(false);
        valueOf(store.writeRowEvent(completedWrite('goal'), milestone, bus.inject));
        expect(rows).toEqual([]);
        expect(heard).toEqual([]);
        expect(valueOf(store.tasks())[0]?.state).toBe('running');
      });
      expect(rows).toEqual(['done']);
      expect(heard.map((e) => e.seq)).toEqual([1, 2]);
      expect(store.lastSeq()).toBe(2);
      expect(db.prepare('SELECT COUNT(*) AS n FROM events').get()?.['n']).toBe(2);
    } finally { db.close(); }
  });

  it('applies the configured completion hook at the public store door and delivers committed events once', () => {
    const checked: string[] = [];
    const store = valueOf(openStore(':memory:', undefined, { completionPolicy: (c) => {
      checked.push(c.kind);
      return err(new Error('receipt required'));
    } }));
    const heard: Stamped[] = [];
    try {
      valueOf(store.ensureTask('t', 'work', 'implement'));
      const publish = (e: Stamped): void => { heard.push(e); };
      expect(store.writeRowEvent({ kind: 'task', id: 't', patch: { state: 'done' } }, milestone, publish)).toMatchObject({ ok: false, error: { message: 'task completion requires task.done evidence' } });
      expect(fakeDone(store, 't')).toMatchObject({ ok: false, error: { message: 'receipt required' } });
      expect(checked).toEqual(['task']);
      expect(store.lastSeq()).toBe(0);
      valueOf(store.writeRowEvent({ kind: 'task', id: 't', patch: { state: 'running' } }, milestone, publish));
      expect(checked).toEqual(['task']);
      expect(heard.map((e) => e.seq)).toEqual([1]);
      expect(valueOf(store.recent(['chat.cleared'], 10))).toEqual(heard);
      const changes = recordChanges(store);
      valueOf(store.transaction(() => {
        expect(store.transaction(() => {
          valueOf(store.updateTask('t', { state: 'failed' }));
          valueOf(store.ensureTask('discarded', 'fake work', 'implement'));
          return err(new Error('discard nested writes'));
        }).ok).toBe(false);
        expect(valueOf(store.task('t'))?.state).toBe('running');
        expect(valueOf(store.task('discarded'))).toBeNull();
        valueOf(store.writeRowEvent({ kind: 'task', id: 't', patch: { state: 'paused' } }, milestone, publish));
        expect(changes.heard).toEqual([]);
        expect(heard.map((e) => e.seq)).toEqual([1]);
        return ok(undefined);
      }));
      expect(changes.heard).toMatchObject([{ state: 'paused' }]);
      expect(heard.map((e) => e.seq)).toEqual([1, 2]);
    } finally { store.close(); }
  });

  it('restores the live-event position as well as the persisted counter through nested rollbacks', async () => {
    const db = await database();
    const store = atomicStores(db);
    const live: PendingEvent = { type: 'turn.thinking', turnId: 'x', tokens: 1, ended: false, at: 1 };
    const fraction = 1 / 65_536;
    try {
      expect(store.nextSeq(milestone)).toBe(1);
      expect(store.nextSeq(live)).toBe(1 + fraction);
      expect(() => transact(db, () => {
        expect(store.nextSeq(milestone)).toBe(2);
        expect(store.nextSeq(live)).toBe(2 + fraction);
        expect(() => transact(db, () => {
          expect(store.nextSeq(milestone)).toBe(3);
          throw new Error('inner rollback');
        })).toThrow('inner rollback');
        expect(store.nextSeq(live)).toBe(2 + 2 * fraction);
        throw new Error('outer rollback');
      })).toThrow('outer rollback');
      expect(store.lastSeq()).toBe(1);
      expect(store.nextSeq(live)).toBe(1 + 2 * fraction);
      expect(store.nextSeq(milestone)).toBe(2);
      expect(db.prepare('SELECT seq FROM events ORDER BY seq').all()).toEqual([{ seq: 1 }, { seq: 2 }]);
    } finally { db.close(); }
  });

  // Four starting counters, each with a goal row and then an event as what fails.
  it.each(Array.from({ length: 8 }, (_, run) => run))('preserves rows, caches and counters after a full rollback and reopen (run %i)', async (run) => {
    const path = join(await tempDir(), 'rolled-back.sqlite');
    seedStore([], path).close();
    const db = openDb(path);
    const store = runningStores(db);
    const { heard, publish } = recordChanges(store);
    const initialSeq = run % 4;
    const snapshot = () => ({
      task: store.task('t'), goal: store.goal('g'),
      retained: valueOf(store.tasks()).map((row) => ({ ...row })),
      counts: store.taskCounts(), outcomes: [...valueOf(store.taskOutcomes('/r'))],
      seq: store.lastSeq(), events: db.prepare('SELECT * FROM events').all(),
      counter: db.prepare('SELECT * FROM upkeep ORDER BY name').all(),
    });
    try {
      for (let seq = 0; seq < initialSeq; seq += 1) store.nextSeq(milestone);
      const before = snapshot();
      const failing = run < 4 ? "UPDATE ON goals WHEN NEW.state = 'done'" : `INSERT ON events WHEN NEW.seq = ${String(initialSeq + 2)}`;
      db.exec(`CREATE TEMP TRIGGER full BEFORE ${failing} BEGIN SELECT RAISE(ROLLBACK, 'full'); END`);
      expect(() => { transact(db, () => {
        valueOf(store.writeRowEvent(completedWrite('task'), milestone, publish));
        expect(store.writeRowEvent(completedWrite('goal'), milestone, publish)).toMatchObject({ ok: false, error: { message: 'full' } });
        // Even if a Result error is handled, subsequent row saves must fail before any SQL can autocommit.
        expect(store.updateGoal('g', { summary: 'escaped' }).ok).toBe(false);
        expect(store.writeRowEvent(completedWrite('goal'), milestone, publish).ok).toBe(false);
        expect(heard).toEqual([]);
      }); }).toThrow('full');
      expect(snapshot()).toEqual(before);
      expect(heard).toEqual([]);
      // The same handle must recover its sequence seed after unwinding.
      db.exec('DROP TRIGGER full');
      valueOf(store.writeRowEvent(completedWrite('task'), milestone, publish));
      expect(store.lastSeq()).toBe(initialSeq + 1);
      expectCommittedTask(store);
    } finally { db.close(); }
    const reopened = valueOf(openStore(path));
    try {
      expect(valueOf(reopened.goal('g'))).toMatchObject({ state: 'running', summary: '' });
      expectCommittedTask(reopened);
      expect(reopened.lastSeq()).toBe(initialSeq + 1);
      expect(valueOf(reopened.recent(['chat.cleared'], 10))).toHaveLength(initialSeq + 1);
    } finally { reopened.close(); }
  });
});
