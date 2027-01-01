import { workerFill } from './usage.js';
import { describe, expect, it } from 'vitest';
import { liveTasks } from './screens/live.js';
import { workingWorkers } from './screens/crew.js';
import { emptyTree, reduceTree, restoreTree, taskSpend, type Tree } from './tree.js';
import { modelOf as saidModel } from './worker-model.js';
import { idleOf } from './derive.js';
import { stampedSchema, type Stamped } from '../core/events.js';
import type { BoardRow } from '../core/rpc.js';
import { moneyOf, spanOf } from './paint/units.js';
import { quietSaid } from './screens/live-fact.js';
import { emptyWatched } from './screens/live-worker.js';
import { boardDrift, taskChanges } from './tree-board.js';
import { formOf } from './forms.js';
import { reviewMissing } from '../harness/reviewed.js';
import { BOARD_FACTS, boardRow } from '../evals/board-fixture.js';

/** The tree after the daemon filed these tasks: only its filing, or its own row, makes a row. */
const filedTree = (...ids: readonly string[]): Tree => ids.map((taskId): Stamped => ({ type: 'task.created', taskId, brief: '', compiled: null, seq: 0, at: 0, repo: '' })).reduce(reduceTree, emptyTree());

describe('tree reducer', () => {
  // The daemon's state and the drawn one are set together: each move an event says leaves `state` the fold of `row`.
  // A check's result heard after the row left its check draws nothing over where the row now stands.
  it.each([
    [{ type: 'task.paused', why: 'by you', lift: '/resume 5' }, 'paused'],
    [{ type: 'task.failed', message: 'stopped from the board' }, 'failed'],
    [{ type: 'task.resumed' }, 'queued'],
  ] as const)('leaves a row that moved during its check as it stands when the red comes late (%o)', (move, row) => {
    let seq = 0;
    const at = (e: object): Stamped => stampedSchema.parse({ ...e, taskId: '5', seq: (seq += 1), at: seq, repo: '' });
    let t = reduceTree(filedTree('5'), at({ type: 'task.started', workerId: 'w-5', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false }));
    t = reduceTree(reduceTree(t, at({ type: 'task.verifying', checks: ['test'] })), at(move));
    const before = t.tasks['5'];
    t = reduceTree(t, at({ type: 'task.verified', passed: false, ungated: false, checks: [{ name: 'test', ok: false, evidence: 'red' }] }));
    expect([t.tasks['5']?.row, t.tasks['5']?.lastAction, t.tasks['5']?.stage]).toEqual([row, before?.lastAction, before?.stage]);
  });

  it('says each task move in the daemon’s own state, and draws it folded', () => {
    let seq = 0;
    const at = (e: object): Stamped => stampedSchema.parse({ ...e, taskId: '4', seq: (seq += 1), at: seq, repo: '' });
    const moves: readonly [object, string, string][] = [
      [{ type: 'task.started', workerId: 'w-4', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false }, 'running', 'running'],
      [{ type: 'task.verifying', checks: ['test'] }, 'verifying', 'running'],
      [{ type: 'task.verified', passed: false, ungated: false, checks: [{ name: 'test', ok: false, evidence: 'red' }] }, 'running', 'running'],
      [{ type: 'task.paused', why: 'by you', lift: '/resume 4' }, 'paused', 'paused'],
      [{ type: 'task.resumed' }, 'queued', 'queued'],
      // A block by its event alone, no board row after it: drawn paused with no clock, and not offered to /remove.
      [{ type: 'task.paused', why: 'behind #3, which failed', lift: '/resume 3', blocked: true }, 'blocked', 'paused'],
      [{ type: 'task.failed', message: 'it failed' }, 'failed', 'failed'],
    ];
    let t = filedTree('4');
    for (const [e, row, state] of moves) {
      t = reduceTree(t, at(e));
      expect([t.tasks['4']?.row, t.tasks['4']?.state]).toEqual([row, state]);
    }
  });

  // A conflict naming paths is what `/merge` meets again; one naming none is not read, and new work of the task clears it.
  it('keeps a merge’s conflict on its task until new work of it is done', () => {
    const conflicted = (files: readonly string[]) => (t: Tree): Tree => reduceTree(t, { type: 'merge.conflicted', workId: '3', into: 'main', files: [...files], tip: 'a', from: 'b', seq: 2, at: 2, repo: '' });
    const done = (t: Tree): Tree => reduceTree(t, { type: 'task.done', taskId: '3', summary: 'done', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 3, at: 3, repo: '' });
    expect(conflicted(['README.md'])(filedTree('3')).tasks['3']?.conflicted).toBe(true);
    expect(conflicted([])(filedTree('3')).tasks['3']?.conflicted).toBeUndefined();
    expect(done(conflicted(['README.md'])(filedTree('3'))).tasks['3']?.conflicted).toBeUndefined();
  });

  // The work's row is built from its own node, so each move of its fix that changes what lands it changes that node.
  it('keeps the fix that lands a refused merge on the work’s node through every move of the fix', () => {
    let seq = 0;
    const at = (e: object): Stamped => stampedSchema.parse({ ...e, seq: (seq += 1), at: seq, repo: '' });
    const work: BoardRow = { ...boardRow(2, 'done'), landsOn: 'main' }, fix: BoardRow = { ...boardRow(9, 'running'), landsOn: 'main', origin: { kind: 'land', ref: '3' } };
    const row = (r: BoardRow) => (t: Tree): Tree => reduceTree(t, at({ type: 'task.row', taskId: r.id, row: r }));
    const carrierOf = (t: Tree) => t.tasks['3']?.carrier;
    const going = [work, fix].map(row).reduce((t, step) => step(t), emptyTree());
    expect(carrierOf(going)).toEqual({ id: '10', done: false });
    const done = row({ ...fix, state: 'done' })(going);
    expect(carrierOf(done)).toEqual({ id: '10', done: true });
    const reviewing = reduceTree(done, at({ type: 'review.priced', taskId: '10', reviewTaskId: '11', ms: 1, costUsd: 0, tokens: 0 }));
    expect(carrierOf(reviewing)).toEqual({ id: '10', done: false });
    const ownConflict = reduceTree(done, at({ type: 'task.alert', taskId: '10', kind: 'no-take', detail: 'not taken — task #10 did not merge — it conflicts with main in a.txt · it is yours' }));
    expect(carrierOf(reduceTree(ownConflict, at({ type: 'merge.conflicted', workId: '10', into: 'main', files: ['a.txt'] })))).toEqual({ id: '10', done: false });
    expect(carrierOf(row({ ...fix, state: 'paused' })(going))).toEqual({ id: '10', done: false });
    expect(carrierOf(row({ ...fix, state: 'failed' })(done))).toBeUndefined();
    expect(carrierOf(row({ ...fix, state: 'merged' })(done))).toBeUndefined();
    expect(carrierOf(reduceTree(done, at({ type: 'task.dismissed', taskId: '10' })))).toBeUndefined();
    // Moves that change nothing of what lands the work leave its node as it stood.
    expect(reduceTree(done, at({ type: 'task.renamed', taskId: '10', name: 'fix' })).tasks['3']).toBe(done.tasks['3']);
    // A restore settles the same in its one pass; of two fixes, the one still able to land it carries it.
    expect(restoreTree([work, { ...fix, state: 'failed' }, { ...fix, id: '11', state: 'done' }]).tasks['3']?.carrier).toEqual({ id: '11', done: true });
  });

  it.each([2_000, 20_000])('tracks bounded task changes without enumerating the table at %i rows', (count) => {
    const restored = restoreTree(Array.from({ length: count }, (_, i) => boardRow(i, 'running')));
    let scans = 0;
    const base = { ...restored, tasks: new Proxy(restored.tasks, {
      ownKeys: (tasks) => { scans += 1; return Reflect.ownKeys(tasks); },
    }) };
    const rename = (tree: Tree, taskId: string, name: string): Tree =>
      reduceTree(tree, { type: 'task.renamed', taskId, name, seq: 1, at: 1, repo: '' });
    const first = rename(base, '1', 'first');
    const batch = rename(rename(first, '2', 'second'), '1', 'latest');
    expect(taskChanges(base.tasks, batch.tasks)).toEqual(['1', '2']);
    expect(batch.tasks['1']?.name).toBe('latest');
    expect(base.tasks['1']?.name).toBe('');
    expect(first.tasks['2']).toBe(base.tasks['2']);
    expect(scans).toBe(0);
    expect(Object.keys(first.tasks)).toEqual(base.order);
    expect(Object.values(first.tasks)[1]).toBe(base.tasks['2']);
    expect({ ...first.tasks }['1']).toBe(first.tasks['1']);
    const file = (tree: Tree, taskId: string): Tree => reduceTree(tree, { type: 'task.created', taskId, brief: '', compiled: null, seq: 1, at: 1, repo: '' });
    const added = file(file(file(first, 'named'), '01'), '0');
    // A name said of a task the daemon never filed makes no row.
    expect(rename(first, 'never filed', 'x').order).toBe(first.order);
    expect(Object.keys(added.tasks)).toEqual(['0', ...base.order, 'named', '01']);
    expect('named' in added.tasks).toBe(true);
    expect('absent' in added.tasks).toBe(false);
    expect(taskChanges(batch.tasks, batch.tasks)).toEqual([]);
    expect(taskChanges(base.tasks, { ...batch.tasks })).toBeNull();
    expect(taskChanges(first.tasks, rename(base, '2', 'another branch').tasks)).toBeNull();
    let long = batch;
    for (let i = 0; i < 100; i += 1) long = rename(long, '1', String(i));
    expect(taskChanges(base.tasks, long.tasks)).toBeNull();
    expect(long.tasks['1']?.name).toBe('99');
  });

  // Task row 105: a CLI that is thinking sends no call and no words, only its spinner, and the board said `quiet 1m`.
  it('counts a working worker’s moving screen as its news, at most once every ten seconds', () => {
    const screen = (at: number): Stamped => ({ type: 'worker.screen', workerId: 'w-3', seq: at, at, repo: '' });
    let t = reduceTree(filedTree('3'), { type: 'task.started', taskId: '3', workerId: 'w-3', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 1, at: 1_000, repo: '' });
    const quiet = (now: number): string | null => quietSaid({ tree: t, watched: emptyWatched, now, taskId: '3' });
    expect(quiet(76_000)).toBe('quiet 1m');
    const before = t;
    t = reduceTree(t, screen(6_000));
    expect(t).toBe(before);
    t = reduceTree(t, screen(71_000));
    expect(quiet(76_000)).toBeNull();
  });

  it('tracks a task through its workers, rotation, waiting and completion', () => {
    let t = emptyTree();
    t = reduceTree(t, { type: 'task.created', taskId: '1', brief: 'pin node', compiled: null, seq: 1, at: 0, repo: '' });
    t = reduceTree(t, { type: 'task.started', taskId: '1', workerId: 'w-1', adapter: 'a', cwd: '/x', rulesHash: 'abcdef12', cardHash: '12345678', reason: '', light: false, seq: 2, at: 10, repo: '' });
    expect(t.tasks['1']?.loaded).toBe('rules abcdef · card 123456');
    t = reduceTree(t, { type: 'worker.usage', taskId: '1', workerId: 'w-1', usage: { input: 5, output: 3, cacheRead: 2, cacheWrite: 0 }, contextTokens: 100, costUsd: 0.01, model: null, window: null, seq: 3, at: 20, repo: '' });
    t = reduceTree(t, { type: 'permission.request', requestId: 'p1', taskId: '1', workerId: 'w-1', tool: 'Bash', what: 'run ls', blastRadius: 'shell', reversible: false, input: {}, seq: 4, at: 30, repo: '' });
    expect(t.workers['w-1']?.state).toBe('waiting');
    t = reduceTree(t, { type: 'permission.decision', requestId: 'p1', decision: 'allow', seq: 5, at: 40, repo: '' });
    expect(t.workers['w-1']?.state).toBe('working');
    t = reduceTree(t, { type: 'worker.rotated', taskId: '1', from: 'w-1', to: 'w-2', contextTokens: 100, seq: 6, at: 50, repo: '' });
    expect(t.tasks['1']?.workers).toEqual(['w-1', 'w-2']);
    expect(t.workers['w-1']?.state).toBe('rotated');
    t = reduceTree(t, { type: 'task.done', taskId: '1', summary: 'done', confidence: 1, workerId: 'w-2', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 7, at: 60, repo: '' });
    expect(t.spend['a']).toEqual({ tokens: 8, costUsd: 0.01 });
  });

  // Loose-ends filed #3: a decision carries only its request id, and the reducer flipped **every** waiting worker
  // to working — so answering one card made every other worker with a card up read `working` while it still sat
  // on its question. Decisions cross repos too (`serve.ts CROSSES_REPOS`), so another repo's answer did it as well.
  it('moves only the worker whose card was answered, and only once its last card is', () => {
    const at = 1_757_000_000_000;
    const asked = (requestId: string, taskId: string, workerId: string): Stamped => ({ type: 'permission.request', requestId, taskId, workerId, tool: 'Bash', what: 'run ls', blastRadius: 'shell', reversible: true, input: {}, seq: 0, at, repo: '' });
    const decided = (requestId: string): Stamped => ({ type: 'permission.decision', requestId, decision: 'allow', seq: 0, at: at + 1, repo: '' });
    const started = (taskId: string, workerId: string): Stamped => ({ type: 'task.started', taskId, workerId, adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 0, at, repo: '' });
    const states = (t: Tree): readonly (string | undefined)[] => ['w-1', 'w-2'].map((id) => t.workers[id]?.state);
    let t = [started('1', 'w-1'), started('2', 'w-2'), asked('p1', '1', 'w-1'), asked('p2', '2', 'w-2'), asked('p3', '2', 'w-2')].reduce(reduceTree, emptyTree());
    expect(states(t)).toEqual(['waiting', 'waiting']);
    // Another repo's card, or one raised before this client attached: nothing here was waiting on it.
    t = reduceTree(t, decided('elsewhere'));
    expect(states(t)).toEqual(['waiting', 'waiting']);
    t = reduceTree(t, decided('p2'));
    expect(states(t)).toEqual(['waiting', 'waiting']);
    t = reduceTree(t, decided('p1'));
    expect(states(t)).toEqual(['working', 'waiting']);
    t = reduceTree(t, decided('p3'));
    expect(states(t)).toEqual(['working', 'working']);
  });

  // The bar must not say `●19 working` while 2 tasks run. A worker a card made — a film's, a side worker's — carries no
  // task and never has a task start, so once a deny moves it back to working, nothing else would end it.
  it('ends a worker a card made, with no task start of its own, when its task ends', () => {
    const at = 1_757_000_000_000;
    const working = (t: Tree): readonly string[] => workingWorkers(t).map((w) => w.workerId);
    let t = reduceTree(emptyTree(), { type: 'task.started', taskId: '7', workerId: 'w-7', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 1, at, repo: '' });
    t = reduceTree(t, { type: 'permission.request', requestId: 'p1', taskId: '7', workerId: 'film-7', tool: 'Bash', what: 'run ls', blastRadius: 'shell', reversible: true, input: {}, seq: 2, at, repo: '' });
    t = reduceTree(t, { type: 'permission.decision', requestId: 'p1', decision: 'deny', seq: 3, at: at + 1, repo: '' });
    expect(working(t)).toEqual(['w-7', 'film-7']);
    // A card with no task (`ref.taskId` null) leaves its worker on the task it has.
    t = reduceTree(t, { type: 'permission.request', requestId: 'p2', taskId: '', workerId: 'w-7', tool: 'Bash', what: 'run ls', blastRadius: 'shell', reversible: true, input: {}, seq: 4, at: at + 1, repo: '' });
    expect(t.workers['w-7']?.taskId).toBe('7');
    t = reduceTree(t, { type: 'task.failed', taskId: '7', message: 'denied', seq: 5, at: at + 2, repo: '' });
    expect(t.workers['film-7']?.state).toBe('rotated');
    expect(working(t)).toEqual([]);
    expect(t.workers['film-7']?.taskId).toBe('7');
  });

  // The same morning: a film on a done task and a chat browse (`chat-<uuid>`, no task at all) have no task end to
  // come, so their own end, sent as their process is given back, retires them — replayed after a restart too.
  it('ends a side worker whose process was given back, and leaves one it never saw or that had finished', () => {
    const card = (requestId: string, workerId: string, seq: number): Stamped => ({ type: 'permission.request', requestId, taskId: 'chat-1', workerId, tool: 'Bash', what: 'run ls', blastRadius: 'shell', reversible: true, input: {}, seq, at: seq, repo: '' });
    const deny = (requestId: string, seq: number): Stamped => ({ type: 'permission.decision', requestId, decision: 'deny', seq, at: seq, repo: '' });
    const end = (workerId: string, seq: number): Stamped => ({ type: 'worker.ended', taskId: 'chat-1', workerId, seq, at: seq, repo: '' });
    let t = [card('p1', 'film-7', 1), deny('p1', 2), card('p2', 'film-8', 3)].reduce(reduceTree, emptyTree());
    expect(workingWorkers(t).map((w) => w.workerId)).toEqual(['film-7']);
    // A card answered after its worker ended does not make it working again.
    t = [end('film-7', 4), end('film-8', 5), deny('p2', 6)].reduce(reduceTree, t);
    expect([t.workers['film-7']?.state, t.workers['film-8']?.state, workingWorkers(t), t.order]).toEqual(['rotated', 'rotated', [], []]);
    expect(Object.keys(reduceTree(t, end('ghost', 7)).workers)).toEqual(['film-7', 'film-8']);
    const done = [
      { type: 'task.started', taskId: '4', workerId: 'w-4', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 8, at: 8, repo: '' },
      { type: 'task.done', taskId: '4', summary: 'done', confidence: 1, workerId: 'w-4', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 9, at: 9, repo: '' },
      { type: 'worker.ended', taskId: '4', workerId: 'w-4', seq: 10, at: 10, repo: '' },
    ] satisfies Stamped[];
    expect(done.reduce(reduceTree, emptyTree()).workers['w-4']?.state).toBe('done');
  });

  it('carries the branch on task.done so the ready row can name it (R29)', () => {
    let t = emptyTree();
    t = reduceTree(t, { type: 'task.created', taskId: '4', brief: 'add a helper', compiled: null, seq: 1, at: 0, repo: '' });
    t = reduceTree(t, { type: 'task.done', taskId: '4', summary: 'done', confidence: 1, workerId: 'w-1', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-4', firstDone: false, reviewOf: null, seq: 2, at: 10, repo: '' });
    expect(t.tasks['4']?.branch).toBe('briefy/task-4');
    const live = liveTasks({ tree: t, waiting: new Set(), stopping: new Set(), now: 20, selected: null, repo: 'r', adapters: [] });
    const ready = live.groups.find((g) => g.group === 'ready');
    expect(ready?.tasks[0]?.mid.map((cell) => cell.text).join('')).toBe('briefy/task-4');
  });

  it('puts the reason a task is parked on its row the moment the alert lands (R29)', () => {
    let t = emptyTree();
    t = reduceTree(t, { type: 'task.created', taskId: '9', brief: 'build me a hello world app', compiled: null, seq: 1, at: 0, repo: '' });
    t = reduceTree(t, { type: 'task.alert', taskId: '9', kind: 'no-start', detail: 'not started — this repo has no checks contract yet', seq: 2, at: 10, repo: '' });
    expect(t.tasks['9']?.lastAction).toBe('not started — this repo has no checks contract yet');
    // Killed while parked: the failure is the row's reason now, not the park it no longer has (2026-09-02).
    t = reduceTree(t, { type: 'task.failed', taskId: '9', message: 'killed by you while queued', seq: 3, at: 20, repo: '' });
    expect(t.tasks['9']).toMatchObject({ state: 'failed', summary: 'killed by you while queued', lastAction: '' });
  });

  // A failed row's reason is the message's first line, never the story under it.
  it('says a failed row\'s reason in its first line and leaves the rest to the trace', () => {
    let t = emptyTree();
    t = reduceTree(t, { type: 'task.created', taskId: '3', brief: 'add a retry', compiled: null, seq: 1, at: 0, repo: '' });
    t = reduceTree(t, { type: 'task.failed', taskId: '3', message: 'verifier: test failed\nI started by reading the route\nℹ fail 1', seq: 2, at: 10, repo: '' });
    const row = liveTasks({ tree: t, waiting: new Set(), stopping: new Set(), now: 20, selected: null, repo: 'r', adapters: [] }).groups.find((g) => g.group === 'failed')?.tasks[0];
    const said = row?.mid.map((cell) => cell.text).join('') ?? '';
    expect(said).toContain('verifier: test failed');
    expect(said).not.toContain('I started');
    // A stop Briefy made itself is no failure (2026-12-05: an early review no longer wanted read red on 15 rows).
    t = reduceTree(t, { type: 'task.created', taskId: '4', brief: 'review #3', compiled: null, seq: 3, at: 11, repo: '' });
    t = reduceTree(t, { type: 'task.failed', taskId: '4', message: 'stopped by Briefy: its early review no longer wanted', seq: 4, at: 12, repo: '' });
    const groups = liveTasks({ tree: t, waiting: new Set(), stopping: new Set(), now: 20, selected: null, repo: 'r', adapters: [] }).groups;
    expect(groups.map((g) => [g.group, g.tasks.map((x) => x.id)])).toEqual([['failed', ['3']], ['done', ['4']]]);
  });

  it('gives the daemon-wide alert (taskId "") and a goal\'s queue alert (taskId "g174") no phantom row', () => {
    let t = emptyTree();
    t = reduceTree(t, { type: 'task.alert', taskId: '', kind: 'no-start', detail: 'BRIEFY_JAIL=off: workers run unconfined on this daemon', seq: 1, at: 0, repo: '' });
    // The merge queue's word on goals must not make blank `queued 0m` rows in Working.
    t = reduceTree(t, { type: 'task.alert', taskId: 'g174', kind: 'queued', detail: 'waits in the merge queue as queue/g174', seq: 2, at: 0, repo: '' });
    t = reduceTree(t, { type: 'task.alert', taskId: 'g161', kind: 'queue-out', detail: 'the merge queue sent goal g161 back', seq: 3, at: 0, repo: '' });
    expect(Object.keys(t.tasks)).toEqual([]);
  });

  // Walk 8, 2026-12-08: the chat's browser check runs under an id of its own and no task is ever filed for it. The
  // gate's word on that id drew a blank `○ 0m` row in Working — "Working 1" beside a bar and a `/status` saying none.
  it('draws no row and counts no work for an alert on a side job that was never filed as a task', () => {
    const side = 'chat-e258c067-d422-4bd1-8dd9-9b70c608308c';
    const said: Stamped = { type: 'task.alert', taskId: side, kind: 'misfiled', detail: 'a browse task is filed to drive a browser, not to change the checkout — allowed by full-auto', seq: 1, at: 5, repo: '' };
    const ended: Stamped = { type: 'worker.ended', taskId: side, workerId: 'w-chat', seq: 2, at: 6, repo: '' };
    const t = [said, ended].reduce(reduceTree, emptyTree());
    const drawn = liveTasks({ tree: t, waiting: new Set(), stopping: new Set(), now: 20, selected: null, repo: 'r', adapters: [] }).groups.flatMap((g) => g.tasks.map((row) => row.id));
    expect({ rows: Object.keys(t.tasks), order: t.order, drawn, working: workingWorkers(t) }).toEqual({ rows: [], order: [], drawn: [], working: [] });
    // Read back on a reconnect, beside the board's own rows: still none.
    expect(reduceTree(restoreTree([boardRow(0, 'running')]), said).order).toEqual(['1']);
  });

  // A plan pins its tasks before it publishes their creation (`goal-plan-filing.ts filePlanTasks`), so a real task's
  // alert can come first: its words are on the row the moment the daemon files it, and a later alert replaces them.
  it('keeps what an alert said of a task ahead of its filing, on the row the filing makes', () => {
    const says = (detail: string, seq: number): Stamped => ({ type: 'task.alert', taskId: '31', kind: 'model-mismatch', detail, seq, at: seq, repo: '' });
    const pinned = 'the plan asked for a model that is signed out — the router picks instead';
    const held = reduceTree(emptyTree(), says(pinned, 1));
    expect(held.order).toEqual([]);
    const filed = reduceTree(held, { type: 'task.created', taskId: '31', brief: 'wire the retry', compiled: null, seq: 2, at: 2, repo: '' });
    expect([filed.order, filed.tasks['31']?.brief, filed.tasks['31']?.lastAction]).toEqual([['31'], 'wire the retry', pinned]);
    expect(reduceTree(filed, says('after #30', 3)).tasks['31']?.lastAction).toBe('after #30');
  });

  // Row 41: a resume taken is work about to start from that moment — the row the board seeds the next client with
  // says `queued` at once, and a client already open must not go on drawing it paused, `resume` on it, until a worker
  // has taken it a slot, a compile and a boot later. Its clock stopped at the pause and runs again.
  it('puts a paused row back in the queue the moment its resume is taken', () => {
    let t = emptyTree();
    t = reduceTree(t, { type: 'task.created', taskId: '9', brief: 'write a note', compiled: null, seq: 1, at: 0, repo: '' });
    t = reduceTree(t, { type: 'task.paused', taskId: '9', why: 'by a restart', lift: '/resume 9', seq: 2, at: 10, repo: '' });
    t = reduceTree(t, { type: 'task.resumed', taskId: '9', seq: 3, at: 20, repo: '' });
    expect(t.tasks['9']).toMatchObject({ state: 'queued', lastAction: '', endedAt: null });
  });

  // Row 41: a task started again with no resume before it — a room at work again after its `/done` — kept the end of
  // its last run, and its span, read from the new start to that old end, said 0m00s for as long as it ran.
  it('runs the clock again for a task started again without a resume', () => {
    const started = (at: number): Stamped => ({ type: 'task.started', taskId: '9', workerId: 'w-1', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: at, at, repo: '' });
    let t = [started(1_000), { type: 'task.done', taskId: '9', summary: 'done', confidence: 1, workerId: 'w-1', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 2, at: 61_000, repo: '' } satisfies Stamped].reduce(reduceTree, filedTree('9'));
    t = reduceTree(t, started(120_000));
    expect(t.tasks['9']).toMatchObject({ state: 'running', endedAt: null });
    expect(spanOf(t.tasks['9'], 180_000)).toBe('1m00s');
  });
});

// The gates on screen (fix 5): the row names the stage the task is at, off the daemon's own events, so a
// verify that takes a minute is not drawn as the worker's last call, and a review is not invisible.
describe('the stage on the row (fix 5)', () => {
  const at = 1_757_000_000_000;
  const stage = (t: Tree): readonly [string | undefined, readonly string[] | undefined] => [t.tasks['5']?.stage, t.tasks['5']?.checks];
  const filed = (): Tree => reduceTree(emptyTree(), { type: 'task.created', taskId: '5', brief: 'add the line', compiled: null, seq: 1, at, repo: '' });
  it('worker → verify (with the checks by name) → worker again when the gate refuses → nothing once it is over', () => {
    let t = filed();
    expect(stage(t)).toEqual(['', []]);
    t = reduceTree(t, { type: 'task.started', taskId: '5', workerId: 'w-5', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 2, at, repo: '' });
    expect(stage(t)).toEqual(['worker', []]);
    t = reduceTree(t, { type: 'task.verifying', taskId: '5', checks: ['test', 'lint'], seq: 3, at, repo: '' });
    expect(stage(t)).toEqual(['verify', ['test', 'lint']]);
    t = reduceTree(t, { type: 'task.verified', taskId: '5', passed: false, checks: [{ name: 'test', ok: false, evidence: '1 failing', rule: '' }], seq: 4, at, repo: '' });
    expect(stage(t)).toEqual(['worker', []]);
    t = reduceTree(t, { type: 'task.verifying', taskId: '5', checks: ['test', 'lint'], seq: 5, at, repo: '' });
    // A pass keeps the stage: the finish is the next event, and a row reading `worker` between the two is a lie.
    t = reduceTree(t, { type: 'task.verified', taskId: '5', passed: true, checks: [{ name: 'test', ok: true, evidence: '', rule: '' }], seq: 6, at, repo: '' });
    expect(stage(t)).toEqual(['verify', ['test', 'lint']]);
    t = reduceTree(t, { type: 'task.done', taskId: '5', summary: 'done', confidence: 1, workerId: 'w-5', kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null, seq: 7, at, repo: '' });
    expect(stage(t)).toEqual(['', []]);
  });

  it('review while the change is read, and nothing once the verdict is in', () => {
    const priced: Stamped = { type: 'review.priced', taskId: '5', reviewTaskId: '6', ms: 0, costUsd: 0, tokens: 0, seq: 2, at, repo: '' };
    const verdict: Stamped = { type: 'task.reviewed', taskId: '5', reviewTaskId: '6', adapter: 'a', blockers: 0, blocking: 0, fixTaskId: '', findings: [], seq: 3, at, repo: '' };
    expect(stage(reduceTree(filed(), priced))).toEqual(['review', []]);
    expect(stage([priced, verdict].reduce(reduceTree, filed()))).toEqual(['', []]);
  });

  // A `/review` asked while the checks run never hides them: its pricing keeps the checks.
  it('a review priced while the checks run leaves the row on its checks', () => {
    const verifying: Stamped = { type: 'task.verifying', taskId: '5', checks: ['test', 'lint'], seq: 2, at, repo: '' };
    const priced: Stamped = { type: 'review.priced', taskId: '5', reviewTaskId: '6', ms: 0, costUsd: 0, tokens: 0, seq: 3, at, repo: '' };
    // Checks run on started work only.
    const begun = (): Tree => reduceTree(filed(), { type: 'task.started', taskId: '5', workerId: 'w-5', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 1, at, repo: '' });
    expect(stage([verifying, priced].reduce(reduceTree, begun()))).toEqual(['verify', ['test', 'lint']]);
    // The finish clears it: an early review the end does not take never holds the row on `review` (the end's own
    // `review.priced` says when it waits on one, `harness/review.ts oneCall`).
    const done: Stamped = { type: 'task.done', taskId: '5', summary: 'done', confidence: 1, workerId: 'w-5', kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null, seq: 4, at, repo: '' };
    const verdict: Stamped = { type: 'task.reviewed', taskId: '5', reviewTaskId: '6', adapter: 'a', blockers: 0, blocking: 0, fixTaskId: '', findings: [], seq: 5, at, repo: '' };
    expect(stage([verifying, priced, done].reduce(reduceTree, begun()))).toEqual(['', []]);
    const atEnd: Stamped = { ...priced, reviewTaskId: '', seq: 6 };
    expect(stage([verifying, priced, done, atEnd].reduce(reduceTree, begun()))).toEqual(['review', []]);
    expect(stage([verifying, priced, done, atEnd, { ...verdict, seq: 7 }].reduce(reduceTree, begun()))).toEqual(['', []]);
    // A review that read nothing ends the stage too: its row says so, and no verdict is coming.
    const unread: Stamped = { type: 'task.alert', taskId: '5', kind: 'declared', detail: reviewMissing({ taskId: '5', reviewTaskId: '', why: 'no model is signed in' }), seq: 7, at, repo: '' };
    expect(stage([verifying, priced, done, atEnd, unread].reduce(reduceTree, begun()))).toEqual(['', []]);
  });

  // S137: a must-fix no fix task took reached no row on a watched dial; it was first said by `/merge`.
  it('says a must-fix no fix task took on the row as the verdict lands — not one a fix took, nor over a room', () => {
    const verdict = (fixTaskId: string, inSession = false): Stamped => ({ type: 'task.reviewed', taskId: '5', reviewTaskId: '', adapter: 'a', blockers: 1, blocking: 2, fixTaskId, ...(inSession ? { inSession } : {}), findings: [], seq: 3, at, repo: '' });
    expect(reduceTree(filed(), verdict('')).tasks['5']?.lastAction).toBe('2 must-fix standing, no fix task — /review 5 reads them');
    expect(reduceTree(filed(), verdict('8')).tasks['5']?.lastAction).toBe('');
    // The sixth walk, 2026-11-29: nor one the writer's own session takes — its own line goes on the row as it starts.
    expect(reduceTree(filed(), verdict('', true)).tasks['5']?.lastAction).toBe('');
    const room = reduceTree(filed(), { type: 'task.started', taskId: '5', workerId: 'w-5', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 2, at, repo: '' });
    expect(reduceTree(room, verdict('')).tasks['5']?.lastAction).toBe('');
  });

  // The sixth walk, 2026-11-29: a shadow hold is said on the row alone. It reached the stored row and no live one: the
  // live row takes a `shadow-held` alert's words, and the conversation draws nothing of it (`forms.ts`).
  it('says a shadow hold on the live row, and nowhere in the chat', () => {
    const held = stampedSchema.parse({ type: 'task.alert', taskId: '5', kind: 'shadow-held', detail: 'not taken — full-auto not switched on', seq: 4, at, repo: '' });
    expect([reduceTree(filed(), held).tasks['5']?.lastAction, formOf(held)]).toEqual(['not taken — full-auto not switched on', null]);
  });

  it('is read off the board row a client attaches with: `verifying` is the gate, `running` the worker', () => {
    const row = (state: string): BoardRow => ({ id: '5', at, updatedAt: at, brief: 'b', mode: 'implement', state, workerId: 'w-5', adapter: 'a', model: null, contextTokens: 0, costUsd: 0, lastAction: '', checks: '', checkpoint: null, rulesHash: '', cardHash: '', summary: '', worktree: null, branch: null, report: null, goalId: null, dependsOn: null, base: null, reviewOf: null, dismissedAt: 0, room: '', name: '' });
    expect(['verifying', 'running', 'done', 'queued'].map((state) => restoreTree([row(state)]).tasks['5']?.stage)).toEqual(['verify', 'worker', '', '']);
  });

  // 2026-10-24: a switch to a 2,000-task project held the window 140-230 ms (`held by cloneObject ← withTask`): the
  // board went in a row at a time, each copying every task before it — 22 s for 20,000 rows, so ~90 s for 40,000.
  // One pass now; this test's own time limit (20 s) is the bound.
  it('restores a 40,000-task board whole, in the order its rows came', () => {
    const tree = restoreTree(Array.from({ length: 40_000 }, (_, i) => boardRow(i, 'done')));
    expect([tree.order.length, Object.keys(tree.workers).length, tree.order[0], tree.order[39_999], tree.tasks['40000']?.state]).toEqual([40_000, 40_000, '1', '40000', 'done']);
  });

  it('reads a blocked row as paused, its clock stopped — never as queued work that keeps the client awake (2026-10-14)', () => {
    const row = (state: string): BoardRow => ({ id: '5', at, updatedAt: at + 1, brief: 'b', mode: 'implement', state, workerId: null, adapter: null, model: null, contextTokens: 0, costUsd: 0, lastAction: '', checks: '', checkpoint: null, rulesHash: '', cardHash: '', summary: '', worktree: null, branch: null, report: null, goalId: null, dependsOn: null, base: null, reviewOf: null, dismissedAt: 0, room: '', name: '' });
    const blocked = restoreTree([row('blocked')]);
    expect(blocked.tasks['5']).toMatchObject({ state: 'paused', endedAt: at + 1 });
    expect(idleOf({ busy: false, tree: blocked })).toBe(true);
    expect(idleOf({ busy: false, tree: restoreTree([row('queued')]) })).toBe(false);
  });
});

describe('the row wears what the conversation no longer says (UITodo C, R29 live path)', () => {
  const at = 0;
  it('keeps a refused gate through a live row, and clears it when the task starts', () => {
    let t = reduceTree(emptyTree(), { type: 'task.created', taskId: '12', brief: 'x', compiled: null, seq: 1, at, repo: '' });
    t = reduceTree(t, { type: 'task.started', taskId: '12', workerId: 'w12', adapter: 'raw-openai', cwd: '/w', rulesHash: 'a', cardHash: 'b', reason: '', light: false, seq: 1, at, repo: '' });
    t = reduceTree(t, { type: 'task.verified', taskId: '12', passed: false, checks: [{ name: 'npm test', ok: true, evidence: '', rule: '' }, { name: 'test -f deps.md', ok: false, evidence: 'missing', rule: 'deps' }], seq: 2, at, repo: '' });
    expect(t.tasks['12']?.lastAction).toBe('gate refused test -f deps.md');
    t = reduceTree(t, { type: 'task.row', taskId: '12', row: boardRow(11, 'running'), seq: 3, at, repo: '' });
    expect(t.tasks['12']?.lastAction).toBe('gate refused test -f deps.md');
    t = reduceTree(t, { type: 'task.verified', taskId: '12', passed: true, checks: [], seq: 4, at, repo: '' });
    expect(t.tasks['12']?.lastAction).toBe('gate refused test -f deps.md');
    t = reduceTree(t, { type: 'task.started', taskId: '12', workerId: 'w12', adapter: 'raw-openai', cwd: '/w', rulesHash: 'a', cardHash: 'b', reason: '', light: false, seq: 5, at, repo: '' });
    expect(t.tasks['12']?.lastAction).toBe('');
  });

  it('says what went back once as that, and a refusal where any red of it is the project’s', () => {
    const once = { name: 'committed', ok: false, evidence: 'uncommitted: ?? c.txt', rule: '', once: true as const }, red = { name: 'test', ok: false, evidence: '1 failed', rule: '' };
    const worn = (checks: readonly (typeof once | typeof red)[]): string | undefined => reduceTree(
      reduceTree(reduceTree(emptyTree(), { type: 'task.created', taskId: '12', brief: 'x', compiled: null, seq: 1, at, repo: '' }),
        { type: 'task.started', taskId: '12', workerId: 'w12', adapter: 'raw-openai', cwd: '/w', rulesHash: 'a', cardHash: 'b', reason: '', light: false, seq: 1, at, repo: '' }),
      { type: 'task.verified', taskId: '12', passed: false, checks: [...checks], seq: 2, at, repo: '' },
    ).tasks['12']?.lastAction;
    expect([worn([once]), worn([once, red])]).toEqual(['went back once for committed', 'gate refused committed · test']);
  });

  it('draws the reason a verdict sent a task back for on its tasks row until something newer is said there', () => {
    const row = (...events: readonly Stamped[]) => liveTasks({ tree: events.reduce(reduceTree, filedTree('12')), waiting: new Set(), stopping: new Set(), now: 20, selected: null, repo: 'r', adapters: [] })
      .groups.flatMap((g) => g.tasks)[0]?.mid.map((cell) => [cell.ink, cell.text]);
    const start: Stamped = { type: 'task.started', taskId: '12', workerId: 'w12', adapter: 'raw-openai', cwd: '/w', rulesHash: 'a', cardHash: 'b', reason: '', light: false, seq: 1, at, repo: '' };
    const verdict = (mark: { readonly once?: true }): Stamped => ({ type: 'task.verified', taskId: '12', passed: false, checks: [{ name: 'committed', ok: false, evidence: '', rule: '', ...mark }], seq: 2, at, repo: '' });
    const later: Stamped = { type: 'task.alert', taskId: '12', kind: 'pr', detail: 'gate refused is only a phrase here', seq: 3, at, repo: '' };
    expect([row(start, verdict({ once: true })), row(start, verdict({})), row(start, verdict({}), later)]).toEqual([[['warn', 'went back once for committed']], [['fail', 'gate refused committed']], [['t3', 'raw-openai']]]);
  });

  it('lets the last alert go when the task finishes — a hold said after the finish stays (T66 row 3)', () => {
    let t = reduceTree(filedTree('4'), { type: 'task.started', taskId: '4', workerId: 'w4', adapter: 'raw-openai', cwd: '/w', rulesHash: 'a', cardHash: 'b', reason: '', light: false, seq: 1, at, repo: '' });
    t = reduceTree(t, { type: 'task.alert', taskId: '4', kind: 'no-start', detail: 'tester: 1 file committed, failing — the builder may not touch it', seq: 2, at, repo: '' });
    t = reduceTree(t, { type: 'task.done', taskId: '4', summary: 'ok', confidence: 1, workerId: 'w4', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-4', firstDone: false, reviewOf: null, seq: 3, at, repo: '' });
    expect(t.tasks['4']?.lastAction).toBe('');
    t = reduceTree(t, { type: 'task.alert', taskId: '4', kind: 'no-take', detail: 'not taken — the review found 1 blocker', seq: 4, at, repo: '' });
    expect(t.tasks['4']?.lastAction).toBe('not taken — the review found 1 blocker');
  });

  it('puts a question nobody answered on the row, and only that', () => {
    let t = reduceTree(emptyTree(), { type: 'task.created', taskId: '3', brief: 'x', compiled: null, seq: 1, at, repo: '' });
    t = reduceTree(t, { type: 'task.answered', taskId: '3', question: 'which database?', answer: 'postgres', from: 'memory', seq: 2, at, repo: '' });
    expect(t.tasks['3']?.lastAction).toBe('');
    t = reduceTree(t, { type: 'task.answered', taskId: '3', question: 'which database?', answer: '', from: 'parked', seq: 3, at, repo: '' });
    expect(t.tasks['3']?.lastAction).toBe('parked on a question: which database?');
  });

  it('marks a failed task\'s worker failed, and a finished review as a review', () => {
    let t = reduceTree(filedTree('2', '9'), { type: 'task.started', taskId: '2', workerId: 'w2', adapter: 'raw-openai', cwd: '/w', rulesHash: 'a', cardHash: 'b', reason: '', light: false, seq: 1, at, repo: '' });
    t = reduceTree(t, { type: 'task.failed', taskId: '2', message: 'verifier: no', seq: 2, at, repo: '' });
    expect(t.workers['w2']?.state).toBe('failed');
    t = reduceTree(t, { type: 'task.done', taskId: '9', summary: 'ok', confidence: 1, workerId: 'w9', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-9', firstDone: false, reviewOf: '2', seq: 3, at, repo: '' });
    expect(t.tasks['9']?.reviewOf).toBe('2');
  });

  it('ends every worker a task had when it starts again or finishes — a replaced one is not still working (R27)', () => {
    let t = emptyTree();
    t = reduceTree(t, { type: 'task.created', taskId: '30', brief: 'review #29', compiled: null, seq: 1, at: 0, repo: '' });
    t = reduceTree(t, { type: 'task.started', taskId: '30', workerId: 'codex-5', adapter: 'codex', cwd: '/x', rulesHash: 'r', cardHash: 'c', reason: 'not codex', light: false, seq: 2, at: 10, repo: '' });
    // codex could not start; the task started again on another worker. The codex node must not stay `working` at 0% in
    // the live block after the task is done.
    t = reduceTree(t, { type: 'task.started', taskId: '30', workerId: 'ollama-6', adapter: 'raw-ollama', cwd: '/x', rulesHash: 'r', cardHash: 'c', reason: '', light: false, seq: 3, at: 20, repo: '' });
    expect(t.workers['codex-5']?.state).toBe('rotated');
    expect(t.workers['ollama-6']?.state).toBe('working');
    t = reduceTree(t, { type: 'task.done', taskId: '30', summary: 'done', confidence: 1, workerId: 'ollama-6', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 4, at: 30, repo: '' });
    expect(Object.values(t.workers).filter((w) => w.state === 'working')).toHaveLength(0);
    // And a task that ends while an earlier worker never said it stopped: that worker is over with it.
    let u = emptyTree();
    u = reduceTree(u, { type: 'task.created', taskId: '14', brief: 'review #12', compiled: null, seq: 1, at: 0, repo: '' });
    u = reduceTree(u, { type: 'task.started', taskId: '14', workerId: 'a', adapter: 'codex', cwd: '/x', rulesHash: 'r', cardHash: 'c', reason: '', light: false, seq: 2, at: 1, repo: '' });
    u = reduceTree(u, { type: 'task.done', taskId: '14', summary: 'done', confidence: 1, workerId: 'b', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 3, at: 2, repo: '' });
    expect(u.workers['a']?.state).toBe('rotated');
  });
});

describe('whole sentences from the runner (R20 review of the worker screen)', () => {
  it('keeps the newest sentence when sentences arrive already trimmed, one event each', () => {
    let t = emptyTree();
    t = reduceTree(t, { type: 'task.started', taskId: '5', workerId: 'w-5', adapter: 'a', cwd: '/x', rulesHash: 'a', cardHash: 'b', reason: '', light: false, seq: 1, at: 0, repo: '' });
    for (const [i, text] of ['Reading the tests.', 'I will edit the file.', 'Then I will run the suite.'].entries()) {
      t = reduceTree(t, { type: 'worker.text', taskId: '5', workerId: 'w-5', text, seq: i + 2, at: 10, repo: '' });
    }
    expect(t.workers['w-5']?.now).toBe('Then I will run the suite.');
  });

  // 2026-11-27, live: a worker's first words were its spec, one long sentence. The row kept it for the whole run and
  // ended it `THE………………`, one more dot for each thing the worker said after it.
  it('lets the next sentence take the place of one cut to its room, with no dots piling up', () => {
    let t = emptyTree();
    t = reduceTree(t, { type: 'task.started', taskId: '5', workerId: 'w-5', adapter: 'a', cwd: '/x', rulesHash: 'a', cardHash: 'b', reason: '', light: false, seq: 1, at: 0, repo: '' });
    const says = (text: string, seq: number): void => { t = reduceTree(t, { type: 'worker.text', taskId: '5', workerId: 'w-5', text, seq, at: 10, repo: '' }); };
    says("Spec: Accept: WHEN formatCents(1234) is called, THE SYSTEM SHALL return '$12.34'; formatCents(-5) returns '-$0.05'.", 2);
    // Its spec line in plain words (`spec-said.ts`), then cut to its room.
    expect(t.workers['w-5']?.now).toBe('Spec: Accept: when formatCents(1234) is called: return…');
    says('The first run failed as expected (module not found).', 3);
    expect(t.workers['w-5']?.now).toBe('The first run failed as expected (module not found).');
    says("Now I'll implement.", 4);
    expect(t.workers['w-5']?.now).toBe("Now I'll implement.");
  });
});

describe('a clock that pauses while a human is asked (A6)', () => {
  const at = 1_000_000;
  const stamp = (o: Record<string, unknown>, seq: number, when: number): Stamped => stampedSchema.parse({ ...o, seq, at: when, repo: '' });
  const running = [
    stamp({ type: 'task.created', taskId: '9', brief: 'b', compiled: null }, 1, at),
    stamp({ type: 'task.started', taskId: '9', workerId: 'w9', adapter: 'a', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false }, 2, at),
  ].reduce(reduceTree, emptyTree());

  it('stops while a card is open and resumes from where it was once it is answered', () => {
    const asked = reduceTree(running, stamp({ type: 'question.asked', questionId: 'q1', text: 'ok?', options: ['y', 'n'], taskId: '9' }, 3, at + 10_000));
    // Ten seconds in, the card is raised: the clock holds at ten seconds however long the card is up.
    expect(spanOf(asked.tasks['9'], at + 10_000)).toBe('0m10s');
    expect(spanOf(asked.tasks['9'], at + 70_000)).toBe('0m10s');
    const answered = reduceTree(asked, stamp({ type: 'question.answered', questionId: 'q1', answer: 'y' }, 4, at + 70_000));
    expect(spanOf(answered.tasks['9'], at + 75_000)).toBe('0m15s');
  });

  // Task row 107: a spec's questions answered before the task began were taken off a span that began after them.
  it('holds nothing from before its start: questions answered first leave the run its own forty seconds', () => {
    const filed = [stamp({ type: 'task.created', taskId: '7', brief: 'b', compiled: null }, 1, at)].reduce(reduceTree, emptyTree());
    const asked = reduceTree(filed, stamp({ type: 'question.asked', questionId: 'q7', text: 'two things first', options: [], taskId: '7' }, 2, at + 13_000));
    const answered = reduceTree(asked, stamp({ type: 'question.answered', questionId: 'q7', answer: 'yes' }, 3, at + 193_000));
    const begun = reduceTree(answered, stamp({ type: 'task.started', taskId: '7', workerId: 'w7', adapter: 'a', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false }, 4, at + 194_000));
    const done = reduceTree(begun, stamp({ type: 'task.done', taskId: '7', summary: 's', confidence: 1, workerId: 'w7', kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null }, 5, at + 234_000));
    expect(spanOf(done.tasks['7'], at + 300_000)).toBe('0m40s');
  });

  it('a permission card pauses it the same way', () => {
    const asked = reduceTree(running, stamp({ type: 'permission.request', requestId: 'r1', taskId: '9', workerId: 'w9', tool: 'Bash', what: 'rm', blastRadius: 'shell', reversible: false, input: {} }, 3, at + 5_000));
    expect(spanOf(asked.tasks['9'], at + 65_000)).toBe('0m05s');
    const decided = reduceTree(asked, stamp({ type: 'permission.decision', requestId: 'r1', decision: 'allow' }, 4, at + 65_000));
    expect(spanOf(decided.tasks['9'], at + 66_000)).toBe('0m06s');
  });
});

// A finished row stays in the crew until the user removes it. The removal is a fact on the task — read off the event
// for the open client, and off the board row for the next one (the live path and the seed path both) — and a task
// that starts again is back in the crew, since a worker is on it.
/** Task 7's worker starting: what the crew's removal and your name for it are both read against. */
const STARTED_AT = 1_757_000_000_000;
const STARTED_7: Stamped = { type: 'task.started', taskId: '7', workerId: 'w-7', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 1, at: STARTED_AT, repo: '' };

describe('a row removed from the crew (row 20)', () => {
  const at = STARTED_AT;
  const started = STARTED_7;
  const failed: Stamped = { type: 'task.failed', taskId: '7', message: 'killed by you', seq: 2, at: at + 1, repo: '' };
  const dismissed: Stamped = { type: 'task.dismissed', taskId: '7', seq: 3, at: at + 2, repo: '' };

  it('is marked by the event, and a new worker on the task unmarks it', () => {
    const gone = [started, failed, dismissed].reduce(reduceTree, filedTree('7'));
    expect(gone.tasks['7']?.dismissed).toBe(true);
    // Nothing else about the task moved: it failed, and its worker still stands for it.
    expect(gone.tasks['7']?.state).toBe('failed');
    expect(gone.workers['w-7']?.state).toBe('failed');
    const back = reduceTree(gone, { ...started, workerId: 'w-8', seq: 4, at: at + 3 });
    expect(back.tasks['7']?.dismissed).toBe(false);
  });

  it('is read off the board row a client attaches with', () => {
    const row: BoardRow = { id: '7', at, updatedAt: at + 2, brief: 'a task', mode: 'implement', state: 'failed', workerId: 'w-7', adapter: 'a', model: null, contextTokens: 0, costUsd: 0, lastAction: '', rulesHash: '', cardHash: '', summary: 'killed by you', branch: null, goalId: null, reviewOf: null, checks: '', checkpoint: null, worktree: null, report: null, dependsOn: null, base: null, dismissedAt: at + 2, room: '', name: '' };
    expect(restoreTree([row]).tasks['7']?.dismissed).toBe(true);
    expect(restoreTree([{ ...row, dismissedAt: 0 }]).tasks['7']?.dismissed).toBe(false);
    // A reconnect seeds the board and then replays the tail (`transcript.tail`): the replayed start would put the
    // row back, so the removal replays too (`core/rpc.ts REPLAYED_EVENTS`) and the last word stands.
    expect([started, failed, dismissed].reduce(reduceTree, restoreTree([row])).tasks['7']?.dismissed).toBe(true);
  });
});

// **What a task cost is the task's, not its last worker's** (the 2026-09-22 drive, row 6). The store had it right
// all along — `tasks.cost_usd` held `1.0283` for a task whose screens all said `$0.24` — because every screen read
// `lastWorkerOf(...).costUsd`, and the last worker of a task with a tester is the builder, which spent the smaller
// half. The tree now carries the bill on the task and the gauges on the worker, which is what each of them is.
describe('the whole task’s cost (row 6)', () => {
  const usage = (workerId: string, costUsd: number, seq: number): Stamped => ({ type: 'worker.usage', taskId: '1', workerId, usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, contextTokens: 100, costUsd, model: null, window: null, seq, at: seq * 10, repo: '' });

  it('sums every worker of the task, and keeps each worker’s own share', () => {
    let t = reduceTree(filedTree('1'), { type: 'task.started', taskId: '1', workerId: 'w-1', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 1, at: 0, repo: '' });
    // The tester writes on its own session and the task goes back to a builder: two workers, one bill.
    t = reduceTree(t, usage('w-1', 0.7841, 2));
    t = reduceTree(t, { type: 'worker.rotated', taskId: '1', from: 'w-1', to: 'w-2', contextTokens: 0, seq: 3, at: 30, repo: '' });
    t = reduceTree(t, usage('w-2', 0.2442, 4));
    expect(t.tasks['1']?.costUsd).toBeCloseTo(1.0283);
    expect(taskSpend(t, '1').costUsd).toBeCloseTo(1.0283);
    expect(t.workers['w-1']?.costUsd).toBeCloseTo(0.7841);
    expect(t.workers['w-2']?.costUsd).toBeCloseTo(0.2442);
    // The context is the live worker's: a window is a thing one session has.
    expect(taskSpend(t, '1').contextTokens).toBe(100);
  });

  it('takes a restored row’s cost as the task’s, and leaves the worker no price it never had', () => {
    const at = 5;
    const row: BoardRow = { id: '1', at, updatedAt: at + 1, brief: 'a task', mode: 'implement', state: 'done', workerId: 'w-2', adapter: 'a', model: null, contextTokens: 33_898, costUsd: 1.0283, lastAction: '', rulesHash: '', cardHash: '', summary: '', branch: null, goalId: null, reviewOf: null, checks: '', checkpoint: null, worktree: null, report: null, dependsOn: null, base: null, dismissedAt: 0, room: '', name: '' };
    const t = restoreTree([row]);
    expect(taskSpend(t, '1').costUsd).toBeCloseTo(1.0283);
    // It was put on the worker, which read as one session having spent the whole task's money.
    expect(t.workers['w-2']?.costUsd).toBe(0);
    // And a client that connects and then watches adds only what happens next — never the seed twice.
    expect(reduceTree(t, usage('w-2', 0.1, 9)).tasks['1']?.costUsd).toBeCloseTo(1.1283);
  });
});

// Task 188: the row said `test ✗✗✗`, and nobody could tell which test was red.
describe('a restored row’s check', () => {
  it('shows the failing test a red check named beside its reading, and nothing more on a green one', () => {
    const green: BoardRow = { id: '1', at: 5, updatedAt: 6, brief: 'a task', mode: 'implement', state: 'running', workerId: 'w-1', adapter: 'a', model: null, contextTokens: 0, costUsd: 0, lastAction: 'Edit', rulesHash: '', cardHash: '', summary: '', branch: null, goalId: null, reviewOf: null, checks: 'test ✓✗✓', checkpoint: null, worktree: null, report: null, dependsOn: null, base: null, dismissedAt: 0, room: '', name: '' };
    const red: BoardRow = { ...green, checks: 'test ✓✗', excerpt: 'FAIL  src/a.test.ts > adds\nFAIL  src/b.test.ts > b' };
    expect(restoreTree([red]).workers['w-1']?.lastTool).toBe('test ✓✗ — FAIL  src/a.test.ts > adds · Edit');
    expect(restoreTree([green]).workers['w-1']?.lastTool).toBe('test ✓✗✓ · Edit');
  });
});

// Task row 66: your name for a worker rides the task — off `task.renamed` for the open client, off the board row for the
// next one (R29) — and a new worker on the task keeps it: the name is the task's, not the process's.
describe('a worker you named (task row 66)', () => {
  const at = STARTED_AT;
  const started = STARTED_7;
  const renamed: Stamped = { type: 'task.renamed', taskId: '7', name: 'eth-check', seq: 2, at: at + 1, repo: '' };

  it('takes the name off the event, keeps it through a new worker, and gives it up for the number', () => {
    const named = [started, renamed].reduce(reduceTree, filedTree('7'));
    expect(named.tasks['7']?.name).toBe('eth-check');
    expect(reduceTree(named, { ...started, workerId: 'w-8', seq: 3, at: at + 2 }).tasks['7']?.name).toBe('eth-check');
    expect(reduceTree(named, { ...renamed, name: '', seq: 3 }).tasks['7']?.name).toBe('');
  });

  it('is read off the board row a client attaches with', () => {
    const row: BoardRow = { id: '7', at, updatedAt: at, brief: 'a task', mode: 'implement', state: 'running', workerId: 'w-7', adapter: 'a', model: null, contextTokens: 0, costUsd: 0, lastAction: '', rulesHash: '', cardHash: '', summary: '', branch: null, goalId: null, reviewOf: null, checks: '', checkpoint: null, worktree: null, report: null, dependsOn: null, base: null, dismissedAt: 0, room: '', name: 'eth-check' };
    expect(restoreTree([row]).tasks['7']?.name).toBe('eth-check');
    expect(restoreTree([{ ...row, name: '' }]).tasks['7']?.name).toBe('');
    // …and where it lands (task row 123): a client that attaches later reads the row, not the event.
    expect(restoreTree([{ ...row, branch: 'feat/x', landsOn: 'main' }]).tasks['7']).toMatchObject({ branch: 'feat/x', landsOn: 'main' });
    expect(restoreTree([row]).tasks['7']?.landsOn).toBe('');
  });

  it('takes its branch and where it lands off `task.landing`, as they change (task row 123)', () => {
    const landing: Stamped = { type: 'task.landing', taskId: '7', branch: 'feat/7', landsOn: 'main', seq: 2, at: at + 1, repo: '' };
    const named = [started, landing, { ...landing, branch: 'feat/check-profile', seq: 3 }, { ...landing, branch: 'feat/check-profile', landsOn: 'dev', seq: 4 }].reduce(reduceTree, filedTree('7'));
    expect(named.tasks['7']).toMatchObject({ branch: 'feat/check-profile', landsOn: 'dev' });
  });
});

// Step 4 (2026-10-13): a key worker's spend read `$0.00` until its turn ended; now the turn so far reads `≈` on top.
describe('a turn under way at list price', () => {
  const usage = (o: { readonly costUsd: number; readonly estimateUsd?: number; readonly seq: number }): Stamped => ({ type: 'worker.usage', taskId: '1', workerId: 'w-1', usage: o.costUsd > 0 ? { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 } : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: 100, costUsd: o.costUsd, model: null, window: null, ...(o.estimateUsd === undefined ? {} : { estimateUsd: o.estimateUsd }), seq: o.seq, at: o.seq * 10, repo: '' });

  it('reads ≈ the billed spend and the estimate, until the turn is billed', () => {
    let t = reduceTree(filedTree('1'), { type: 'task.started', taskId: '1', workerId: 'w-1', adapter: 'raw-openai', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 1, at: 0, repo: '' });
    // Billed, then a request priced mid-turn, then a context reading with no price (it stays), then the turn billed.
    const said = [usage({ costUsd: 0.5, seq: 2 }), usage({ costUsd: 0, estimateUsd: 0.07, seq: 3 }), usage({ costUsd: 0, seq: 4 }), usage({ costUsd: 0.08, seq: 5 })].map((e) => {
      t = reduceTree(t, e);
      return moneyOf(taskSpend(t, '1'));
    });
    expect(said).toEqual(['$0.50', '≈$0.57', '≈$0.57', '$0.58']);
  });
});

// Queue red on g194 (2026-10-28): the model on a worker's node is what the vendor says served the last turn, and only
// a live switch outranks it — README's "After a live switch, the Board keeps the chosen model, while each call's usage
// stays with the model that served it" and docs/sdk.md on `worker.usage`. The goal pinned the model the task spawned
// on instead, so a task started on x-opus-5-5 and served by x-sonnet-5 drew the model it never ran on (the inspector
// head in `screens/board-model.test.ts`) and no report could correct it. Both rules hold here, at the reducer.
describe('the model a worker’s usage says served it', () => {
  const started = (model: string | null): Stamped => ({ type: 'task.started', taskId: '9', workerId: 'w-9', adapter: 'codex', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, model, seq: 1, at: 10, repo: '' });
  const served = (model: string | null, seq: number, asked?: string): Stamped => ({ ...(asked === undefined ? {} : { asked }), type: 'worker.usage', taskId: '9', workerId: 'w-9', usage: { input: 5, output: 3, cacheRead: 0, cacheWrite: 0 }, contextTokens: 100, costUsd: 0.01, model, window: null, seq, at: seq * 10, repo: '' });
  const switchedTo = (model: string, seq: number): Stamped => ({ type: 'worker.retargeted', taskId: '9', workerId: 'w-9', model, effort: '', seq, at: seq * 10, repo: '' });
  const modelOf = (...events: readonly Stamped[]): string | undefined => events.reduce(reduceTree, emptyTree()).workers['w-9']?.model;

  it('names what served the last turn, keeps a known model through a reading that names none, and holds a live switch while the calls from before it finish', () => {
    expect(modelOf(started('x-opus-5-5'), served('x-sonnet-5', 2)), 'the model the vendor says served the turn replaces the one the task spawned on').toBe('x-sonnet-5');
    expect(modelOf(started('x-opus-5-5'), served(null, 2)), 'a reading that names no model leaves the known one alone').toBe('x-opus-5-5');
    expect(modelOf(started('x-opus-5-5'), switchedTo('gpt-6-astra', 2), served('x-opus-5-5', 3), served('x-opus-5-5', 4)), 'a live switch stands while every call from before it finishes on the old model').toBe('gpt-6-astra');
  });

  it('lets the window go with the model a switch left, and takes the next one from the model it moved to', () => {
    const windowOf = (...events: readonly Stamped[]): unknown => { const w = events.reduce(reduceTree, emptyTree()).workers['w-9']; return w === undefined ? null : workerFill(w); };
    const said = (model: string | null, seq: number, window: number | null): Stamped => ({ type: 'worker.usage', taskId: '9', workerId: 'w-9', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: 100_000, costUsd: 0, model, window, seq, at: seq * 10, repo: '' });
    const before = [started('x-opus-5-5'), said('x-opus-5-5', 2, 1_000_000)];
    const known = (share: number, window: string) => ({ share, used: '100k', window });
    const unknown = { share: null, used: '100k', window: '' };
    expect(windowOf(...before)).toEqual(known(0.1, '1M'));
    expect(windowOf(...before, switchedTo('gpt-6-astra', 3))).toEqual(unknown);
    expect(windowOf(...before, switchedTo('gpt-6-astra', 3), said('x-opus-5-5', 4, 1_000_000)), 'a call from before the switch says the window it left').toEqual(unknown);
    expect(windowOf(...before, switchedTo('gpt-6-astra', 3), said('gpt-6-astra', 4, 200_000))).toEqual(known(0.5, '200k'));
    expect(windowOf(...before, switchedTo('gpt-6-astra', 3), said(null, 4, 200_000)), 'a CLI that never names its model still says its window').toEqual(known(0.5, '200k'));
    const meter: Stamped = { type: 'worker.meter', taskId: '9', workerId: 'w-9', meter: { limits: [], context: { used: 100_000, window: 1_000_000 } }, seq: 3, at: 30, repo: '' };
    expect(windowOf(...before, meter, switchedTo('gpt-6-astra', 4)), 'what its CLI said of the model it left goes too').toEqual(unknown);
    expect(windowOf(...before, switchedTo('x-opus-5-5', 3)), 'a switch of effort alone keeps it').toEqual(known(0.1, '1M'));
  });

  it('says a model no answer named as the one asked for, and only once an answer came back', () => {
    const said = (...events: readonly Stamped[]): string => { const w = events.reduce(reduceTree, emptyTree()).workers['w-9']; return w === undefined ? '' : saidModel(w); };
    const start = started('x-opus-5-5');
    expect(said(start)).toBe('x-opus-5-5');
    expect(said(start, served(null, 2))).toBe('x-opus-5-5 (asked for)');
    expect(said(start, served(null, 2), served('x-sonnet-5', 3))).toBe('x-sonnet-5');
    expect(said(start, served('x-sonnet-5', 2), served(null, 3)), 'a turn that named none is not said as served by the one before it').toBe('x-opus-5-5 (asked for)');
    expect(said(start, served(null, 2), switchedTo('gpt-6-astra', 3))).toBe('gpt-6-astra');
    expect(said(started(null), served(null, 2))).toBe('');
    // The CLI chose the model itself: the one its session was set to is all that is known.
    const set = served(null, 2, 'gpt-6-astra');
    expect(said(started(null), set)).toBe('gpt-6-astra (asked for)');
    expect(said(start, set)).toBe('x-opus-5-5 (asked for)');
    const restored = restoreTree([{ ...boardRow(0, 'done'), id: '9', workerId: 'w-9', model: 'x-opus-5-5', modelUnnamed: true }]).workers['w-9'];
    expect(restored === undefined ? '' : saidModel(restored)).toBe('x-opus-5-5 (asked for)');
  });
});

// A client can draw a task working in verify while the daemon has it merged, and miss tasks the daemon has started and
// ended. This is the comparison of the two.
describe('the tree set against the daemon’s board (S208)', () => {
  const row = (id: string, state: string, dismissedAt = 0): BoardRow => ({ ...boardRow(0, 'done'), id, state, dismissedAt });

  it('says nothing where they agree, the board’s words read as the tree reads them', () => {
    const rows = [row('1', 'verifying'), row('2', 'blocked'), row('3', 'failed', 5)];
    expect(boardDrift(restoreTree(rows).tasks, rows)).toBe('');
  });

  it('names a state that differs, a task missing either side, and a removal one side has', () => {
    const here = restoreTree([row('693', 'verifying'), row('5', 'done'), row('6', 'done')]).tasks;
    const there = [row('693', 'merged'), row('698', 'done'), row('6', 'done', 9)];
    expect(boardDrift(here, there)).toBe("task 693: running here, merged on the daemon · task 698: missing here (done on the daemon) · task 6: removed on the daemon, not here · task 5: here, not on the daemon's board");
  });

  it('caps what it names, and counts the rest', () => {
    const there = Array.from({ length: 11 }, (_, i) => row(String(i + 1), 'done'));
    expect(boardDrift({}, there)).toBe(`${there.slice(0, 8).map((r) => `task ${r.id}: missing here (done on the daemon)`).join(' · ')} · and 3 more`);
  });
});

// Scale step 6b: a row as it changes, said live — a task the tree holds takes what the row says best and keeps what its
// events drew finer; one it has not seen comes in whole; one removed leaves the crew.
describe('a task.row', () => {
  const live = (row: BoardRow | null, id = '7'): Stamped => ({ type: 'task.row', taskId: id, row, seq: 9, at: 900 });
  it('moves a held row on and keeps the clock its events started', () => {
    const filed = reduceTree(emptyTree(), { type: 'task.created', taskId: '7', brief: 'b', compiled: null, seq: 1, at: 100 });
    const started = reduceTree(filed, { type: 'task.started', taskId: '7', workerId: 'w-7', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 2, at: 100 });
    const verifying = reduceTree(started, { type: 'task.verifying', taskId: '7', checks: ['unit'], seq: 3, at: 200 });
    const running = reduceTree(verifying, live({
      ...boardRow(6, 'running'), ...BOARD_FACTS, lastAction: 'reading src/new.ts', at: 50, updatedAt: 700,
    }));
    expect(running.tasks['7']?.lastAction).toBe('');
    expect(running.tasks['7']?.stage).toBe('verify');
    expect(running.tasks['7']?.checks).toBe(verifying.tasks['7']?.checks);
    expect(running.tasks['7']).toMatchObject({ ...BOARD_FACTS, brief: 'b' });
    const t = reduceTree(running, live({ ...boardRow(6, 'done'), summary: 'landed', at: 50, updatedAt: 800 }));
    expect([t.tasks['7']?.state, t.tasks['7']?.summary, t.tasks['7']?.startedAt, t.tasks['7']?.endedAt]).toEqual(['done', 'landed', 100, 800]);
    // Absent facts mean unknown, including when a reconnect reaches an older daemon.
    for (const field of ['change', 'review', 'plan']) expect(t.tasks['7']).toHaveProperty(field, undefined);
    const merged = reduceTree(t, { type: 'task.merged', taskId: '7', branch: 'b7', files: [], auto: false, seq: 10, at: 1_000 });
    expect(merged.tasks['7']).toMatchObject({ mergedAt: 1_000 });
    const renamed = reduceTree(merged, live({ ...boardRow(6, 'done'), state: 'merged', mergedAt: 1_000, updatedAt: 2_000, name: 'later name' }));
    expect(renamed.tasks['7']).toMatchObject({ mergedAt: 1_000, name: 'later name' });
  });

  it('moves the line of a wait the tree holds past its first dot, and no other line', () => {
    const wait = 'qwen3: loading the model first';
    const held = [
      { type: 'task.created', taskId: '7', brief: 'b', compiled: null, seq: 1, at: 100, repo: '' },
      { type: 'task.started', taskId: '7', workerId: 'w-7', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 2, at: 200, repo: '' },
      { type: 'task.alert', taskId: '7', kind: 'no-start', detail: `${wait} · 10 s so far`, seq: 3, at: 300, repo: '' },
    ] satisfies readonly Stamped[];
    const says = (lastAction: string): string | undefined => reduceTree(held.reduce<Tree>(reduceTree, emptyTree()), live({ ...boardRow(6, 'running'), lastAction })).tasks['7']?.lastAction;
    expect([says(`${wait} · 3 min so far`), says('bash')]).toEqual([`${wait} · 3 min so far`, `${wait} · 10 s so far`]);
  });

  // One owner of the board (2026-12-09): a row guessed from an event stood `queued` with no clock, and nothing closed it.
  it('makes a row only from the daemon’s filing or its own row, whatever else is said of the task first', () => {
    const said: readonly Stamped[] = [
      { type: 'goal.approved', goalId: 'g1', taskIds: ['7'], seq: 1, at: 1, repo: '' },
      { type: 'task.started', taskId: '7', workerId: 'w-7', adapter: 'a', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 2, at: 2, repo: '' },
      { type: 'worker.usage', taskId: '7', workerId: 'w-7', usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, contextTokens: 100, costUsd: 0.1, model: null, window: null, seq: 3, at: 3, repo: '' },
      { type: 'task.renamed', taskId: '7', name: 'n', seq: 4, at: 4, repo: '' },
      { type: 'task.verifying', taskId: '7', checks: ['unit'], seq: 5, at: 5, repo: '' },
      { type: 'task.resumed', taskId: '7', seq: 6, at: 6, repo: '' },
      { type: 'task.dismissed', taskId: '7', seq: 7, at: 7, repo: '' },
    ];
    const unfiled = said.reduce(reduceTree, emptyTree());
    expect([unfiled.order, Object.keys(unfiled.tasks)]).toEqual([[], []]);
    // Its row, when the daemon says it, is the task as the board holds it.
    const row: BoardRow = { ...boardRow(6, 'running'), goalId: 'g1', name: 'n' };
    expect(reduceTree(unfiled, live(row)).tasks['7']).toEqual(restoreTree([row]).tasks['7']);
  });

  // Walk 8: a goal's task is merged on its row alone, and its card read `review` after the merge.
  it('ends the stage of a finished row the daemon’s row moves to another end', () => {
    const done = ([
      { type: 'task.done', taskId: '7', summary: 'ok', confidence: 1, workerId: 'w-7', kept: { facts: 0, decisions: 0 }, branch: 'b7', firstDone: false, reviewOf: null, seq: 2, at: 200, repo: '' },
      { type: 'review.priced', taskId: '7', reviewTaskId: '8', ms: 0, costUsd: 0, tokens: 0, seq: 3, at: 300, repo: '' },
    ] satisfies Stamped[]).reduce(reduceTree, filedTree('7'));
    expect(done.tasks['7']?.stage).toBe('review');
    // Said again while it is still done, the review stands; merged, it is over, and the clock keeps the finish.
    expect(reduceTree(done, live({ ...boardRow(6, 'done'), updatedAt: 800 })).tasks['7']?.stage).toBe('review');
    expect(reduceTree(done, live({ ...boardRow(6, 'done'), state: 'merged', mergedAt: 900, updatedAt: 900 })).tasks['7']).toMatchObject({ state: 'merged', stage: '', endedAt: 200 });
  });

  it('brings in a task it has not seen, as on connect, and takes one removed out of the crew', () => {
    const row: BoardRow = {
      ...boardRow(6, 'running'),
      change: { added: 0, removed: 0, files: 0 },
      review: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' },
      plan: { done: 0, total: 0 },
      mergedAt: 1_000,
    };
    const t = reduceTree(emptyTree(), live(row));
    const restored = restoreTree([row]);
    expect(t).toEqual(restored);
    expect(restored.tasks['7']?.change).toEqual(row.change);
    expect(restored.tasks['7']?.review).toEqual(row.review);
    expect(restored.tasks['7']?.plan).toEqual(row.plan);
    expect(restored.tasks['7']?.mergedAt).toBe(1_000);
    expect(reduceTree(t, live(null)).tasks['7']?.dismissed).toBe(true);
    expect(reduceTree(emptyTree(), live(null))).toEqual(emptyTree());
  });

  // The first-time walk, 2026-11-28: a review, a plan and a goal's step are filed with no compiled line, so their events
  // name no mode and no goal; the board then listed each finished one under needs you.
  it('takes the mode, goal and reviewed task its events never named', () => {
    const filed = reduceTree(emptyTree(), { type: 'task.created', taskId: '7', brief: 'b', compiled: null, seq: 1, at: 100 });
    expect([filed.tasks['7']?.mode, filed.tasks['7']?.goal, filed.tasks['7']?.reviewOf]).toEqual(['', '', null]);
    const t = reduceTree(filed, live({ ...boardRow(6, 'done'), mode: 'review', goalId: 'g1', reviewOf: '5' }));
    expect([t.tasks['7']?.mode, t.tasks['7']?.goal, t.tasks['7']?.reviewOf]).toEqual(['review', 'g1', '5']);
    // What its events did name stays.
    const named = reduceTree(emptyTree(), { type: 'task.created', taskId: '7', brief: 'b', compiled: { task: 'b', constraints: [], doneWhen: [], mode: 'implement' }, seq: 1, at: 100 });
    expect(reduceTree(named, live({ ...boardRow(6, 'done'), mode: 'review' })).tasks['7']?.mode).toBe('implement');
  });

  // A goal's tasks are merged on their rows alone (no `task.merged`): the tail replayed over the restored board turned them
  // back to `done`, and "Done today" said 3 after a reopen where it had said 9.
  it('restores a review the board says is out as the review stage, as the live path sets it', () => {
    expect(restoreTree([{ ...boardRow(6, 'done'), reviewing: true }]).tasks['7']?.stage).toBe('review');
    expect(restoreTree([boardRow(6, 'done')]).tasks['7']?.stage).toBe('');
  });

  it('keeps a restored merge when the finish replayed after it is older', () => {
    const restored = restoreTree([{ ...boardRow(6, 'done'), state: 'merged', mergedAt: 1_000, goalId: 'g1' }]);
    const done = (at: number): Stamped => ({ type: 'task.done', taskId: '7', summary: 'did it', confidence: 1, workerId: 'w6', kept: { facts: 0, decisions: 0 }, branch: 'b7', firstDone: false, reviewOf: null, seq: 2, at, repo: '' });
    expect(reduceTree(restored, done(900)).tasks['7']?.state).toBe('merged');
    // A finish after that merge is new work on landed code.
    expect(reduceTree(restored, done(1_100)).tasks['7']?.state).toBe('done');
  });
});
