// Scale step 6b (design §4.6): every row change is said, once a turn of the loop, only to the connections that read
// rows and asked for them; a client that was away is caught up by the store's seq and the rows' times, or told to read
// afresh.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { watch, type FSWatcher } from 'node:fs';
import * as files from 'node:fs/promises';
import { boardRow, type RowChange, type RowPlan, type RowReview } from '../core/board-row.js';
import { PROGRESS } from '../core/budgets.js';
import { createBus, stampedSchema, type EventBus, type Stamped } from '../core/events.js';
import { CAN, TOPIC, type Hello } from '../core/hello.js';
import { boardResult } from '../core/rpc.js';
import { err, ok, type Result } from '../core/result.js';
import { taskIn, type Store } from '../memory/store.js';
import { forRepo } from '../memory/store-repo.js';
import { formOf } from '../ui/forms.js';
import { reduceTree, restoreTree } from '../ui/tree.js';
import { pricedIds } from '../providers/models-fixture.js';
import { costUsd } from '../providers/models.js';
import type { WorkerEvent } from '../workers/adapter.js';
import { commitFiles, fixtureRepo, gitSync, headSha, until } from '../workers/fixture.js';
import { unjailed } from '../workers/jail.js';
import { emptyCheckpoint, emptyReport } from '../workers/report.js';
import * as checkout from '../workers/daemon-git.js';
import { boardHandlers, hands } from './board-list.js';
import { freshStore, held } from './fixture.js';
import { relayed } from './task-fixture.js';
import { hears } from './hello.js';
import { resumeHandlers } from './resume.js';
import { holding, rowFacts, rowNews } from './row-news.js';
import { watchProgress } from './progress.js';
import { reviewFact } from './severity.js';
import { moveOf } from './slot-waits.js';
import * as work from './work-now.js';
import { resumeTaskRow } from './task-stop.js';
import { fakeDone } from './completion-fixture.js';

/** Every git the daemon itself ran, and the numstats among them: what a change is counted with (`changes.ts`). */
const ran = vi.hoisted((): { git: number; numstat: number; answer: typeof import('../core/git-output.js').git | null } => ({ git: 0, numstat: 0, answer: null }));
vi.mock('../core/git-output.js', async (load) => {
  const real = await load<typeof import('../core/git-output.js')>();
  return { ...real, git: (cwd: string, args: readonly string[]) => {
    ran.git += 1; if (args.includes('--numstat')) ran.numstat += 1;
    return (ran.answer ?? real.git)(cwd, args);
  } };
});
vi.mock('node:fs', async (load) => {
  const real = await load<typeof import('node:fs')>();
  return { ...real, watch: vi.fn(real.watch) };
});
vi.mock('node:fs/promises', async (load) => {
  const real = await load<typeof import('node:fs/promises')>();
  return { ...real, lstat: vi.fn(real.lstat) };
});

const REPO = '/r';
const turn = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });
/** Long enough for git on a loaded machine, inside the test's own 20 s: how long it took is never what is asserted. */
const GIT_WAIT_MS = 15_000;

/** A fresh store, its bus, and every task.row said on that bus. */
const hearing = (): { readonly store: Store; readonly bus: EventBus; readonly heard: Stamped[] } => {
  const bus = createBus();
  const heard: Stamped[] = [];
  bus.subscribe((e) => { if (e.type === 'task.row') heard.push(e); });
  return { store: freshStore(), bus, heard };
};

/** Tool calls through the real leg relay, with an in-process worker and no checkout or git. */
const relayPlan = (h: ReturnType<typeof hearing>, calls: readonly WorkerEvent[], workerId = 'w'): Promise<void> =>
  relayed(h, '7', calls, { adapter: 'raw-openai', input: 'keep the plan', workerId });

describe('a task Briefy has in hand', () => {
  it('is said as it is taken and let go where it is finished, and never where it is not', async () => {
    const h = hearing();
    try {
      for (const id of ['7', '8']) h.store.ensureTask(id, 'the work', 'implement');
      expect(fakeDone(h.store, '7', { repo: REPO }).ok).toBe(true);
      expect(h.store.updateTask('8', { repo: REPO, state: 'merged' }).ok).toBe(true);
      await holding(h, ['7', '8'], () => Promise.resolve());
      expect(h.heard.map((e) => (e.type === 'task.row' ? [e.taskId, e.row?.inHand] : []))).toEqual([['7', true], ['7', undefined]]);
    } finally { h.store.close(); }
  });

  it('is let go of where saying its row threw', async () => {
    const h = hearing(), work = vi.fn(() => Promise.resolve());
    const store: Store = { ...h.store, task: () => { throw new Error('the store is shut'); } };
    await expect(holding({ store, bus: h.bus }, ['7', '8'], work)).rejects.toThrow('the store is shut');
    expect([hands.has('7'), hands.has('8'), work.mock.calls.length]).toEqual([false, false, 0]);
    h.store.close();
  });
});

describe('plan counts from the worker relay', () => {
  const call = (name: string, input: unknown): WorkerEvent => ({ type: 'tool', id: 'p', name, input, parent: null });
  const keeping = (): ReturnType<typeof hearing> => {
    const h = hearing();
    h.store.ensureTask('7', 'keep the plan', 'implement');
    h.store.updateTask('7', { repo: REPO, state: 'running' });
    return h;
  };

  // A model that loads for an hour says so sixty times: once as an alert, which is kept, and then on the row alone.
  it('says a wait said again on the row without another alert, and counts it as no wait for a slot', async () => {
    const h = keeping(), alerts: Stamped[] = [];
    h.bus.subscribe((e) => { if (e.type === 'task.alert') alerts.push(e); });
    const waits = (minutes: number): WorkerEvent => ({ type: 'retry', attempt: null, of: null, inMs: null, reason: `loading · ${String(minutes)} min so far`, ...(minutes === 0 ? {} : { again: true }) });
    const written = vi.spyOn(h.store, 'updateTask');
    try {
      await relayPlan(h, Array.from({ length: 61 }, (_, i) => waits(i)));
      const lines = written.mock.calls.flatMap(([, patch]) => (patch.lastAction?.includes('loading') === true ? [patch.lastAction] : []));
      expect([lines.length, lines.at(-1)]).toEqual([61, 'selected model: loading · 60 min so far']);
      expect(alerts.map(moveOf)).toEqual([{ id: '7', why: null }]);
    } finally { h.store.close(); }
  });

  it.each(['TodoWrite', 'update_plan'])('keeps %s counts on the stored row and task.row, writing only changed counts', async (name) => {
    const h = keeping();
    const offs = [rowNews(h.store, h.bus, () => true), rowFacts(h.store, h.bus)];
    const update = vi.spyOn(h.store, 'updateTask');
    const planWrites = () => update.mock.calls.flatMap(([, patch]) => patch.plan === undefined ? [] : [patch.plan]);
    const matching = (plan: RowPlan): void => {
      expect(taskIn(h.store, '7')?.plan).toEqual(plan);
      expect(h.heard.at(-1)).toMatchObject({ type: 'task.row', repo: REPO, taskId: '7', row: { plan } });
    };
    try {
      const todos = [{ content: 'read', status: 'completed' }, { content: 'write', status: 'in_progress' }, { content: 'test', status: 'pending' }];
      await relayPlan(h, [call(name, { todos })]);
      matching({ done: 1, total: 3 });
      expect(planWrites()).toEqual([{ done: 1, total: 3 }]);
      await relayPlan(h, [call(name, { todos: todos.map((item) => ({ ...item, content: `${item.content} again` })) }), call('Read', {}), call(name, { todos: 'invalid' }), call('TaskUpdate', { taskId: '99', status: 'completed' })]);
      matching({ done: 1, total: 3 });
      expect(planWrites()).toHaveLength(1);
      await relayPlan(h, [call('TaskUpdate', { taskId: '2', status: 'completed' })]);
      matching({ done: 2, total: 3 });
      await relayPlan(h, [call('TaskCreate', { subject: 'fresh list' })], 'next');
      matching({ done: 0, total: 1 });
      await relayPlan(h, [call(name, { todos: [] })], 'next');
      matching({ done: 0, total: 0 });
      expect(planWrites()).toEqual([{ done: 1, total: 3 }, { done: 2, total: 3 }, { done: 0, total: 1 }, { done: 0, total: 0 }]);
    } finally {
      update.mockRestore();
      for (const off of offs) off();
      h.store.close();
    }
  });

  it('says what work that billed nothing would cost, on each row a usage writes, the board’s own, and no row at rest', async () => {
    const h = keeping(), off = rowNews(h.store, h.bus, () => true), [model = ''] = pricedIds();
    const spent = { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 }, once = costUsd(model, spent) ?? 0;
    const used = (billed: number, on: string | null = model): WorkerEvent => ({ type: 'usage', usage: spent, contextTokens: null, costUsd: billed, model: on, window: null });
    const said = (): unknown => h.heard.map((e) => (e.type === 'task.row' ? e.row : null)).at(-1);
    try {
      await relayPlan(h, [used(0), used(0), used(3)]);
      await turn();
      expect(once).toBeGreaterThan(0);
      expect(said()).toMatchObject({ costUsd: 3, listUsd: 2 * once });
      const listed = await new Map(boardHandlers(h.store, REPO, undefined)).get('board.list')?.(undefined);
      expect(listed).toMatchObject({ ok: true, value: [{ id: '7', costUsd: 3, listUsd: 2 * once }] });
      expect(h.heard.reduce(reduceTree, restoreTree([])).tasks['7']).toMatchObject({ costUsd: 3, listUsd: 2 * once });
      await relayPlan(h, [used(0, 'nobody-priced-it')]);
      await turn();
      expect(said()).toMatchObject({ costUsd: 3, listUsd: null });
      h.store.updateTask('7', { state: 'failed' });
      await turn();
      expect(said()).not.toHaveProperty('listUsd');
    } finally {
      off();
      h.store.close();
    }
  });

  it('says when plan counts could not be saved and keeps the last persisted counts', () => {
    const h = keeping();
    h.store.updateTask('7', { plan: { done: 1, total: 2 } });
    const off = rowFacts(h.store, h.bus);
    const alerts: Stamped[] = [];
    h.bus.subscribe((e) => { if (e.type === 'task.alert') alerts.push(e); });
    const update = vi.spyOn(h.store, 'updateTask').mockReturnValue(err(new Error('store refused')));
    try {
      h.bus.emit({ type: 'worker.tool', taskId: '7', workerId: 'w', name: 'update_plan', input: { todos: [{ content: 'read', status: 'completed' }] }, parent: null, id: 'p' });
      expect(taskIn(h.store, '7')?.plan).toEqual({ done: 1, total: 2 });
      expect(alerts).toMatchObject([{ type: 'task.alert', repo: REPO, taskId: '7', detail: 'plan counts unavailable: store refused' }]);
    } finally {
      update.mockRestore();
      off();
      h.store.close();
    }
  });
});

describe('every row change, said', () => {
  it('is one task.row a turn of the loop for each row written, the newest, on its repo — and none with the switch off', async () => {
    const { store, bus, heard } = hearing();
    let on = true;
    const off = rowNews(store, bus, () => on);
    store.ensureTask('7', 'fix the login', 'implement');
    store.updateTask('7', { repo: REPO, state: 'running' });
    store.updateTask('7', { lastAction: 'reading' });
    await turn();
    expect(heard.map((e) => [e.type === 'task.row' ? e.row?.state : null, e.type === 'task.row' ? e.row?.lastAction : null, e.repo])).toEqual([['running', 'reading', REPO]]);
    store.deleteTask('7');
    await turn();
    expect(heard.at(-1)).toMatchObject({ type: 'task.row', taskId: '7', row: null });
    on = false;
    store.ensureTask('8', 'quiet', 'implement');
    await turn();
    expect(heard).toHaveLength(2);
    off();
    store.close();
  });
});

describe("each row's facts beside its words (board data, 2026-10-24)", () => {
  it('says the persisted merge time on row news and the board after a later rename', async () => {
    const { store, bus, heard } = hearing();
    const off = rowNews(store, bus, () => true);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      store.ensureTask('7', 'land this', 'implement');
      store.updateTask('7', { repo: REPO, state: 'merged' });
      clock.mockReturnValue(2_000);
      store.updateTask('7', { name: 'later name' });
      await turn();
      const listed = await new Map(boardHandlers(store, REPO, undefined)).get('board.list')?.(undefined);
      const rows = boardResult.parse(listed?.ok === true ? listed.value : null);
      const said = heard.at(-1);
      expect(rows[0]).toMatchObject({ mergedAt: 1_000, updatedAt: 2_000 });
      expect(said).toMatchObject({ type: 'task.row', row: { mergedAt: 1_000 } });
      expect(restoreTree(rows).tasks['7']?.mergedAt).toBe(1_000);
    } finally { clock.mockRestore(); off(); store.close(); }
  });

  /** A repo whose `feat/x` changed two files and the lock file nobody reads (`changes.ts QUIET`). */
  const worked = async (): Promise<{ readonly repo: string; readonly base: string }> => {
    const repo = await fixtureRepo({ 'a.ts': 'a\n', 'b.ts': 'b\n' }, 'base');
    const base = headSha(repo);
    gitSync(repo, ['checkout', '-q', '-b', 'feat/x']);
    await commitFiles(repo, { 'a.ts': 'a2\n', 'b.ts': 'b\nb2\n', 'package-lock.json': '{}\n' }, 'the work');
    gitSync(repo, ['checkout', '-q', '-']);
    return { repo, base };
  };
  const PLAN = { todos: [{ content: 'read it', status: 'completed' }, { content: 'fix it', status: 'in_progress' }, { content: 'test it', status: 'pending' }] };
  const FACTS: { readonly change: RowChange; readonly review: RowReview; readonly plan: RowPlan } = { change: { added: 2, removed: 1, files: 2 }, review: { state: 'reviewed', blocking: 1, other: 1, confidence: 0.9, upTo: 'abc123' }, plan: { done: 1, total: 3 } };

  it('puts the change, the review and the plan on the row a report leaves, and its task.row says the same', async () => {
    const { repo, base } = await worked();
    const { store, bus, heard } = hearing();
    const offs = [rowNews(store, bus, () => true), rowFacts(store, bus)];
    store.ensureTask('7', 'fix the login', 'implement');
    store.updateTask('7', { state: 'running' });
    bus.emit({ type: 'worker.tool', taskId: '7', workerId: 'w', name: 'TodoWrite', input: PLAN, parent: null, id: 'c' });
    expect(fakeDone(store, '7', { repo, branch: 'feat/x', base, report: JSON.stringify(emptyReport({ summary: 'fixed it' })), review: reviewFact([{ severity: 'must-fix' }, { severity: 'nit' }, { severity: 'blocker', superseded: 'not so' }], { confidence: 0.9, upTo: 'abc123' }) }).ok).toBe(true);
    expect(await until(() => taskIn(store, '7')?.change !== undefined, GIT_WAIT_MS)).toBe(true);
    await turn();
    const listed = await new Map(boardHandlers(store, repo, undefined)).get('board.list')?.(undefined);
    const said = heard.at(-1);
    const row = said?.type === 'task.row' ? said.row : null;
    expect([taskIn(store, '7'), boardResult.parse(listed?.ok === true ? listed.value : null)[0], row]).toMatchObject([FACTS, FACTS, FACTS]);
    // A row without them is still a row to every reader: an older daemon's, and one nothing has counted yet.
    const older = Object.fromEntries(Object.entries(row ?? {}).filter(([key]) => !(key in FACTS)));
    expect([Object.keys(older).length, boardRow.safeParse(older).success]).toEqual([Object.keys(row ?? {}).length - 3, true]);
    for (const off of offs) off();
    store.close();
  });

  it('lists 2,000 rows with their facts and asks git nothing, parsing no body', async () => {
    const store = freshStore();
    for (let i = 1; i <= 2000; i += 1) {
      store.ensureTask(String(i), `task ${String(i)}`, 'implement');
      store.updateTask(String(i), { repo: REPO, branch: `briefy/task-${String(i)}`, report: JSON.stringify(emptyReport()), ...FACTS });
    }
    const list = new Map(boardHandlers(store, REPO, undefined)).get('board.list');
    const [git, parse] = [ran.git, vi.spyOn(JSON, 'parse')];
    const answer = await list?.(undefined);
    const asked = [ran.git - git, parse.mock.calls.length];
    parse.mockRestore();
    expect(asked).toEqual([0, 0]);
    const rows = boardResult.parse(answer?.ok === true ? answer.value : null);
    expect([rows.length, rows[1999]]).toMatchObject([2000, { id: '2000', ...FACTS }]);
    store.close();
  });

  it('counts five writes of one turn of the loop with one numstat, and the row moving again with one more', async () => {
    const { repo, base } = await worked();
    const store = freshStore();
    const off = rowFacts(store, createBus());
    store.ensureTask('7', 'fix the login', 'implement');
    const before = ran.numstat;
    store.updateTask('7', { repo, branch: 'feat/x', base, state: 'running' });
    store.updateTask('7', { checks: 'test …' });
    store.updateTask('7', { lastAction: 'reading a.ts' });
    store.updateTask('7', { checks: 'test ✓' });
    store.updateTask('7', { state: 'verifying' });
    expect(await until(() => taskIn(store, '7')?.change?.files === 2, GIT_WAIT_MS)).toBe(true);
    expect(ran.numstat - before).toBe(1);
    gitSync(repo, ['checkout', '-q', 'feat/x']);
    await commitFiles(repo, { 'c.ts': 'c\n' }, 'more work');
    gitSync(repo, ['checkout', '-q', '-']);
    expect(fakeDone(store, '7').ok).toBe(true);
    expect(await until(() => taskIn(store, '7')?.change?.files === 3, GIT_WAIT_MS)).toBe(true);
    // The count's own write moved nothing it reads: no third.
    expect(ran.numstat - before).toBe(2);
    off();
    store.close();
  });
});

describe('change counts after completed writes', () => {
  const closes: (() => void)[] = [];
  const output = '4\t2\ta.ts\0-\t-\timage.png\0';
  const start = (read: () => Promise<Result<string, string>> = () => Promise.resolve(ok(output))) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = hearing(); const ranges: string[] = []; const alerts: Extract<Stamped, { type: 'task.change-unavailable' }>[] = [];
    ran.answer = (_cwd, args) => {
      if (!args.includes('--numstat')) return Promise.resolve(ok('base'));
      ranges.push(args[3] ?? '');
      return read();
    };
    const facts = rowFacts(h.store, h.bus);
    const offs = [rowNews(h.store, h.bus, () => true), facts];
    const stop = (): void => { for (const off of offs) off(); };
    closes.push(() => { stop(); h.store.close(); });
    h.bus.subscribe((e) => { if (e.type === 'task.change-unavailable') alerts.push(e); });
    h.store.ensureTask('7', 'edit the code', 'implement');
    h.store.updateTask('7', { repo: REPO, state: 'running', branch: 'feat/x' });
    const call = (id: string, name = 'Write'): void => { h.bus.emit({ type: 'worker.tool', taskId: '7', workerId: 'w', name, input: {}, parent: null, id }); };
    const result = (id: string): void => { h.bus.emit({ type: 'worker.result', taskId: '7', workerId: 'w', id, tail: '', ok: true, lines: [] }); };
    const write = (): void => { h.bus.forRepo(REPO).emit({ type: 'task.worktree', taskId: '7', quiet: false }); };
    const quiet = (): void => { h.bus.forRepo(REPO).emit({ type: 'task.worktree', taskId: '7', quiet: true }); };
    const burst = (): void => { for (let i = 0; i < 5; i += 1) { call(String(i)); write(); result(String(i)); } quiet(); };
    const report = async (text: string): Promise<void> => {
      expect(fakeDone(h.store, '7', { report: text }).ok).toBe(true);
      await vi.runAllTimersAsync();
    };
    return { ...h, ranges, alerts, call, result, write, quiet, burst, report, stop, retainedCharacters: facts.retainedCharacters };
  };
  const reading = () => {
    const waiting = held(ok(output));
    const finish = async (): Promise<void> => { waiting.land(); await vi.runAllTimersAsync(); };
    return { ...start(() => waiting.calls() === 0 ? waiting.call() : Promise.resolve(ok('8\t3\ta.ts\0'))), waiting, finish };
  };
  afterEach(() => {
    closes.splice(0).forEach((close) => { close(); });
    ran.answer = null; vi.restoreAllMocks(); vi.useRealTimers();
  });

  it('counts only the checkout quiet moment, never reads, tool starts, results or streamed words', async () => {
    const h = start();
    h.call('read', 'Read'); h.result('read');
    h.store.updateTask('7', { lastAction: 'thinking', checks: 'test ✓' });
    await vi.runAllTimersAsync();
    expect(h.ranges).toEqual([]);
    for (let i = 0; i < 5; i += 1) {
      h.call(String(i)); h.write(); h.result(String(i));
      await vi.advanceTimersByTimeAsync(PROGRESS.quietMs / 2);
    }
    expect(h.ranges).toEqual([]);
    h.quiet();
    await vi.runAllTimersAsync();
    expect(h.ranges).toEqual(['base..feat/x']);
    expect(taskIn(h.store, '7')?.change).toEqual({ added: 4, removed: 2, files: 2 });
    expect(h.heard.at(-1)).toMatchObject({ type: 'task.row', row: { change: { added: 4, removed: 2, files: 2 } } });
  });

  it.each(['quiet', 'writing again'])('serializes newer quiet moments behind the in-flight count while %s', async (state) => {
    const h = reading();
    for (let i = 0; i < 3; i += 1) { h.burst(); await vi.runAllTimersAsync(); }
    expect([h.ranges.length, h.waiting.calls()]).toEqual([1, 1]);
    if (state === 'writing again') h.write();
    h.waiting.land();
    await vi.advanceTimersByTimeAsync(PROGRESS.quietMs / 2);
    expect(h.ranges).toHaveLength(state === 'quiet' ? 2 : 1);
    if (state === 'writing again') { h.quiet(); await vi.runAllTimersAsync(); }
    expect(h.ranges).toHaveLength(2);
    expect(taskIn(h.store, '7')?.change).toEqual({ added: 8, removed: 3, files: 1 });
  });

  it.each(['', 'missing-result'])('counts five delayed writes with id "%s" and no results through the one checkout watch', async (id) => {
    let contents = '';
    const h = start(() => Promise.resolve(ok(contents)));
    class CheckoutWatch extends EventEmitter implements FSWatcher {
      close = vi.fn();
      ref(): this { return this; }
      unref(): this { return this; }
    }
    const watcher = new CheckoutWatch();
    const watched = vi.mocked(watch).mock.calls.length;
    vi.mocked(watch).mockImplementationOnce((...args: Parameters<typeof watch>) => {
      const listener = args.at(-1);
      if (typeof listener === 'function') watcher.on('change', listener);
      return watcher;
    });
    // Poll fallback sees the same checkout as the watch, even when its file event is lost.
    vi.spyOn(checkout, 'daemonGit').mockImplementation(() => Promise.resolve(ok(contents === '' ? '' : ' M a.ts\0')));
    vi.spyOn(files, 'lstat').mockRejectedValue(new Error('path gone'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const onRow = vi.fn(); const onBackwards = vi.fn();
    const progress = watchProgress({ taskId: '7', cwd: REPO, base: '', jail: unjailed(), check: null, bus: h.bus.forRepo(REPO), busy: () => true, onRow, onBackwards });
    closes.push(progress.stop);
    for (let i = 0; i < 5; i += 1) h.call(id === '' ? '' : `${id}-${String(i)}`);
    await vi.advanceTimersByTimeAsync(PROGRESS.quietMs * 2);
    expect([h.ranges.length, taskIn(h.store, '7')?.change]).toEqual([0, undefined]);
    contents = output;
    if (id === '') for (let i = 0; i < 5; i += 1) watcher.emit('change', 'change', 'a.ts');
    else await vi.advanceTimersByTimeAsync(PROGRESS.pollMs);
    await vi.advanceTimersByTimeAsync(PROGRESS.quietMs);
    expect([h.ranges.length, taskIn(h.store, '7')?.change]).toEqual([1, { added: 4, removed: 2, files: 2 }]);
    expect(h.heard.at(-1)).toMatchObject({ type: 'task.row', row: { change: { added: 4, removed: 2, files: 2 } } });
    await vi.advanceTimersByTimeAsync(PROGRESS.pollMs);
    expect([h.ranges.length, vi.mocked(watch).mock.calls.length - watched, onRow.mock.calls.length, onBackwards.mock.calls.length, progress.history()]).toEqual([1, 1, 0, 0, []]);
    progress.stop();
    watcher.emit('change', 'change', 'a.ts');
    await vi.advanceTimersByTimeAsync(PROGRESS.pollMs);
    expect([h.ranges.length, vi.getTimerCount()]).toEqual([1, 0]);
  });

  it('counts actual writes independently of slow results and abandoned calls at handover', async () => {
    const h = start();
    h.call('slow');
    await vi.runAllTimersAsync();
    expect(h.ranges).toHaveLength(0);
    h.write(); h.quiet();
    await vi.runAllTimersAsync();
    expect(h.ranges).toHaveLength(1);
    h.result('slow');
    await vi.runAllTimersAsync();
    expect(h.ranges).toHaveLength(1);
    h.call('abandoned');
    h.bus.emit({ type: 'worker.rotated', taskId: '7', from: 'w', to: 'new', contextTokens: 0 });
    h.burst();
    await vi.runAllTimersAsync();
    h.result('abandoned');
    await vi.runAllTimersAsync();
    expect(h.ranges).toHaveLength(2);
  });

  it('discards a write scheduled for a repo the task has left', async () => {
    const h = start();
    h.burst();
    h.store.updateTask('7', { repo: '/other' });
    await vi.runAllTimersAsync();
    expect(h.ranges).toEqual([]);
  });

  it.each(['paused', 'failed', 'queued', 'deleted', 'disposed'])('drops pending write counts when %s', async (state) => {
    const waiting = held(ok(output));
    const h = start(waiting.call);
    h.burst();
    await vi.runAllTimersAsync();
    h.burst();
    await vi.runAllTimersAsync();
    h.burst();
    if (state === 'deleted') h.store.deleteTask('7');
    else if (state === 'disposed') h.stop();
    else h.store.updateTask('7', { state, report: 'stopped' });
    expect([h.retainedCharacters(), vi.getTimerCount()]).toEqual([0, 0]);
    h.call('late'); h.result('late'); h.write(); h.quiet();
    waiting.land();
    await vi.runAllTimersAsync();
    expect([h.ranges.length, taskIn(h.store, '7')?.change, h.retainedCharacters()]).toEqual([1, undefined, 0]);
  });

  it('keeps reads serialized across pauses and resumes after dropping stopped-row state immediately', async () => {
    const h = reading();
    h.burst();
    await vi.runAllTimersAsync();
    for (let i = 0; i < 2; i += 1) {
      expect(h.store.updateTask('7', { state: 'paused' }).ok).toBe(true);
      expect(h.retainedCharacters()).toBe(0);
      expect(resumeTaskRow(h, '7').ok).toBe(true);
      expect(h.store.updateTask('7', { state: 'running' }).ok).toBe(true);
      h.burst();
      await vi.runAllTimersAsync();
    }
    expect([h.ranges.length, h.waiting.calls()]).toEqual([1, 1]);
    await h.finish();
    expect([h.ranges.length, taskIn(h.store, '7')?.change]).toEqual([2, { added: 8, removed: 3, files: 1 }]);
  });

  it.each(['paused', 'failed', 'queued'])('keeps checkpoint plan counts when %s without retaining stopped-row state', async (state) => {
    const h = start();
    h.call('pending');
    h.store.updateTask('7', { checkpoint: JSON.stringify(emptyCheckpoint({ done: ['read'], remaining: ['fix', 'test'] })) });
    h.store.updateTask('7', { state });
    expect(vi.getTimerCount()).toBe(0);
    expect(h.retainedCharacters()).toBe(0);
    await vi.runAllTimersAsync();
    expect([taskIn(h.store, '7')?.plan, h.ranges.length]).toEqual([{ done: 1, total: 3 }, 0]);
    h.store.updateTask('7', { checkpoint: JSON.stringify(emptyCheckpoint({ done: ['read', 'fix'], remaining: ['test'] })) });
    await vi.runAllTimersAsync();
    expect(h.heard.at(-1)).toMatchObject({ type: 'task.row', row: { plan: { done: 2, total: 3 } } });
    expect([h.retainedCharacters(), h.ranges.length]).toEqual([0, 0]);
  });

  it('keeps no bodies or completed-row state for 2,000 done rows and starts no counts on unrelated writes', async () => {
    const h = start();
    h.store.deleteTask('7');
    const body = 'large report, brief and summary body\n'.repeat(300);
    for (let i = 1; i <= 2000; i += 1) {
      const id = String(i);
      h.store.ensureTask(id, `${id}\n${body}`, 'implement');
      expect(fakeDone(h.store, id, { repo: REPO, branch: 'feat/x', report: body, summary: body }).ok).toBe(true);
    }
    // Before settling, only ids and flags are queued, never 2,000 copies of the body.
    expect(h.retainedCharacters()).toBeLessThan(100_000);
    await vi.runAllTimersAsync();
    expect(h.ranges).toHaveLength(2000);
    expect(h.retainedCharacters()).toBe(0);
    const before = ran.git;
    const list = new Map(boardHandlers(h.store, REPO, undefined)).get('board.list');
    await list?.(undefined);
    for (let i = 1; i <= 2000; i += 1) h.store.updateTask(String(i), { checks: 'test ✓', lastAction: 'complete' });
    await vi.runAllTimersAsync();
    expect([ran.git - before, h.retainedCharacters()]).toEqual([0, 0]);
  });

  it('uses the shown checkout while running, then the branch at reports, including same-length replacements', async () => {
    const h = start();
    vi.spyOn(work, 'liveTree').mockImplementation((row) => Promise.resolve(row.state === 'done' ? null : 'working-tree'));
    h.burst();
    await vi.runAllTimersAsync();
    expect(fakeDone(h.store, '7', { report: 'first', review: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' }, plan: { done: 1, total: 2 } }).ok).toBe(true);
    h.store.updateTask('7', { checks: 'test ✓' });
    await vi.runAllTimersAsync();
    h.store.updateTask('7', { report: 'other' });
    await vi.runAllTimersAsync();
    expect(h.ranges).toEqual(['base..working-tree', 'base..feat/x', 'base..feat/x']);
    const facts = { change: { added: 4, removed: 2, files: 2 }, review: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' }, plan: { done: 1, total: 2 } };
    expect(taskIn(h.store, '7')).toMatchObject(facts);
    expect(h.heard.at(-1)).toMatchObject({ type: 'task.row', row: facts });
  });

  it('discards an in-flight reading after reports replace it and counts only the newest report next', async () => {
    const h = reading();
    h.burst();
    await vi.runAllTimersAsync();
    await h.report('first');
    await h.report('other');
    expect(h.ranges).toHaveLength(1);
    await h.finish();
    expect(h.ranges).toHaveLength(2);
    expect(h.heard.filter((e) => e.type === 'task.row' && e.row?.change !== undefined)).toMatchObject([
      { type: 'task.row', row: { change: { added: 8, removed: 3, files: 1 } } },
    ]);
    expect(h.retainedCharacters()).toBe(0);
  });

  it.each(['git refusal', 'thrown failure', 'invalid counts'])('keeps %s in the trace and preserves the last known counts', async (failure) => {
    const h = start(() => {
      if (failure === 'thrown failure') return Promise.reject(new Error('reader broke'));
      return Promise.resolve(failure === 'git refusal' ? err('cannot read branch') : ok('bad\t2\ta.ts\0'));
    });
    h.store.updateTask('7', { change: { added: 1, removed: 0, files: 1 } });
    h.burst();
    await vi.runAllTimersAsync();
    const reason = failure === 'git refusal' ? 'cannot read branch' : failure === 'thrown failure' ? 'reader broke' : 'NaN';
    h.burst();
    await vi.runAllTimersAsync();
    expect(h.alerts.map((e) => e.detail)).toEqual([expect.stringContaining(reason), expect.stringContaining(reason)]);
    expect(h.alerts.map((e) => formOf(stampedSchema.parse(e)))).toEqual([null, null]);
    const said = h.heard.at(-1);
    if (said?.type !== 'task.row' || !said.row) throw new Error('no task row');
    const tree = restoreTree([said.row]);
    expect(h.alerts.reduce(reduceTree, tree)).toBe(tree);
    expect(taskIn(h.store, '7')?.change).toEqual({ added: 1, removed: 0, files: 1 });
  });

  it('keeps a successful empty diff as zero counts', async () => {
    const h = start(() => Promise.resolve(ok('')));
    h.burst();
    await vi.runAllTimersAsync();
    expect(taskIn(h.store, '7')?.change).toEqual({ added: 0, removed: 0, files: 0 });
  });
});

describe('what a connection hears, by its hello', () => {
  const row = { type: 'task.row', taskId: '7', row: null, seq: 1, at: 1 } satisfies Stamped;
  const told = { type: 'task.told', taskId: '7', text: 'x', seq: 2, at: 1 } satisfies Stamped;
  const other = { type: 'task.told', taskId: '9', text: 'x', seq: 3, at: 1 } satisfies Stamped;
  const card = { type: 'question.answered', questionId: 'q', answer: 'y', seq: 4, at: 1 } satisfies Stamped;
  const hello = (o: Partial<Hello>): Hello => ({ wire: 1, client: 't', capabilities: [], ...o });
  const heard = (h: Hello | undefined): readonly number[] => [row, told, other, card].filter((e) => hears(h, e)).map((e) => e.seq);

  it('is everything but rows for a client with no hello, or one that does not read rows', () => {
    expect([heard(undefined), heard(hello({}))]).toEqual([[2, 3, 4], [2, 3, 4]]);
  });

  it('adds rows where it reads them, and narrows to the topics it names', () => {
    expect(heard(hello({ capabilities: [CAN.rows] }))).toEqual([1, 2, 3, 4]);
    expect(heard(hello({ capabilities: [CAN.rows], topics: [TOPIC.rows] }))).toEqual([1]);
    expect(heard(hello({ capabilities: [CAN.rows], topics: [`${TOPIC.task}7`] }))).toEqual([1, 2, 4]);
    expect(heard(hello({ topics: [`${TOPIC.task}9`] }))).toEqual([3, 4]);
  });

  it('sends a goal subscriber its completion and cards without streaming unrelated work', () => {
    const topic = hello({ topics: [`${TOPIC.goal}g3`] });
    const done = { type: 'goal.done', goalId: 'g3', summary: 'read', done: 1, failed: 0, notes: 0, seq: 5, at: 1 } satisfies Stamped;
    expect(hears(topic, done)).toBe(true);
    expect(hears(topic, { ...done, goalId: 'g4' })).toBe(false);
    expect(heard(topic)).toEqual([4]);
  });
});

describe('a resume', () => {
  const answer = async (store: Store, method: string, params: unknown): Promise<unknown> => {
    const handler = new Map(resumeHandlers(store, { folder: '/nowhere', repo: REPO })).get(method);
    const r = await handler?.(params);
    return r?.ok === true ? r.value : r;
  };

  it('reads the conversation after a seq, says `more` past its limit, and for a seq this store never gave', async () => {
    const store = freshStore();
    const bus = createBus((e) => store.nextSeq(e));
    const seqs = ['a', 'b', 'c'].map((input) => bus.emit({ type: 'turn.started', turnId: input, input, kind: 'chat' })?.seq ?? 0);
    const after = (seq: number, limit?: number): Promise<unknown> => answer(store, 'transcript.since', { seq, ...(limit === undefined ? {} : { limit }) });
    expect(await after(seqs[0] ?? 0)).toMatchObject({ more: false, events: [{ turnId: 'b' }, { turnId: 'c' }] });
    expect(await after(seqs[0] ?? 0, 1)).toMatchObject({ more: true, events: [{ turnId: 'b' }] });
    // A live event's seq is a fraction past a kept one: after it is after its whole number.
    expect(await after((seqs[1] ?? 0) + 0.5)).toMatchObject({ more: false, events: [{ turnId: 'c' }] });
    expect(await after((seqs[2] ?? 0) + 1000)).toEqual({ more: true, events: [] });
    store.close();
  });

  // 2026-11-24: a finished answer's words are packed into its first row (`store-events.ts`), at or before the seq a
  // client dropped mid-answer holds: the rows after it were the end alone, and the window kept half an answer as done.
  describe('mid-answer', () => {
    /** One answer in `repo` — a worker's row between its pieces, which packing joins across — and where each stands. */
    const answering = () => {
      const store = freshStore();
      const bus = createBus((e) => store.nextSeq(e));
      const said = (e: Parameters<EventBus['emit']>[0], repo = REPO): number => bus.forRepo(repo).emit(e)?.seq ?? 0;
      const words = (text: string, turnId = 'a', repo = REPO): number => said({ type: 'turn.delta', turnId, text }, repo);
      const ends = (turnId = 'a', repo = REPO): number => said({ type: 'turn.done', turnId, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 1 }, repo);
      const started = said({ type: 'turn.started', turnId: 'a', input: 'why', kind: 'chat' });
      const [one, two] = [words('One. '), words('Two. ')];
      const worker = said({ type: 'worker.text', taskId: '7', workerId: 'w', text: 'reading' });
      const three = words('Three.');
      const after = (seq: number): Promise<unknown> => answer(forRepo(store, REPO), 'transcript.since', { seq });
      /** What is said so far packed, and each of these then read afresh. */
      const afresh = async (...held: readonly number[]): Promise<void> => {
        store.packWords();
        for (const seq of held) expect(await after(seq)).toEqual({ more: true, events: [] });
      };
      return { store, words, ends, after, afresh, started, one, two, worker, three };
    };
    const WHOLE = { type: 'turn.delta', text: 'One. Two. Three.' };

    it('is the words after the seq while they stand in rows of their own', async () => {
      const a = answering();
      expect(await a.after(a.two)).toMatchObject({ more: false, events: [{ text: 'Three.' }] });
      a.store.close();
    });

    it('is read afresh once the words are packed behind the seq, whichever event inside them it is', async () => {
      const a = answering();
      a.ends();
      await a.afresh(a.one, a.two, a.worker);
      a.store.close();
    });

    it('is read afresh where a daemon stopped mid-answer and the next one packed what it had said', async () => {
      const a = answering();
      await a.afresh(a.one);
      // The whole read ends on the packed row: what joins that row after it is not lost to the next resume.
      a.words(' Four.');
      a.ends();
      await a.afresh(a.one);
      a.store.close();
    });

    it('is a resume where no word it misses is packed behind it', async () => {
      const a = answering();
      const done = a.ends();
      a.store.packWords();
      expect(await a.after(a.started)).toMatchObject({ more: false, events: [WHOLE, { type: 'turn.done' }] });
      expect(await a.after(a.three)).toMatchObject({ more: false, events: [{ type: 'turn.done' }] });
      // Answers after it, this folder's and another's, are packed past the seq it holds: nothing of theirs is behind it.
      for (const [turnId, repo] of [['b', REPO], ['c', '/other']] as const) {
        for (const text of ['Left ', 'right']) a.words(text, turnId, repo);
        a.ends(turnId, repo);
      }
      a.store.packWords();
      expect(await a.after(done)).toMatchObject({ more: false, events: [{ text: 'Left right' }, { type: 'turn.done', turnId: 'b' }] });
      a.store.close();
    });
  });

  it('reads the rows written after a time, and every id held, so a row gone since is one the ids do not name', async () => {
    const store = freshStore();
    for (const id of ['1', '2']) {
      store.ensureTask(id, `task ${id}`, 'implement');
      store.updateTask(id, { repo: REPO });
    }
    const one = store.task('1');
    const before = one.ok && one.value !== null ? one.value.updatedAt : 0;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    store.updateTask('2', { state: 'running' });
    expect(await answer(store, 'board.since', { at: before })).toMatchObject({ rows: [{ id: '2', state: 'running' }], ids: ['1', '2'] });
    expect(await answer(store, 'board.since', {})).toEqual({ ok: false, error: 'board.since needs {at}' });
    store.close();
  });
});
