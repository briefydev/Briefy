import { expectNoTaskFailures } from './retry-fixture.js';
// A turn that ends without the worker failing keeps its work (the owner's speed drive, 2026-09-25).
//
// Working turns survive the clock. Silent turns go on from their checkout, in their conversation where it can be taken up, without a vendor checkpoint ask.
//
// Off the network: a DNS outage ended three workers with "Can't reach the API server" and each task failed for good
// ("it should work automatically when internet is back"). Now the task waits, says it is offline, and the same
// session carries on when the vendor's API answers again.
//
// The first-event clock is shortened here (`vi.hoisted`), never raced: the mechanism is the product's, the minutes the
// test's. Every worker below says its first word at once, so only a leg that waits on purpose ever meets it.
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Stamped } from '../core/events.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { err, ok } from '../core/result.js';
import { createSemaphore } from '../core/semaphore.js';
import { givenBack, modelTurn, WAITS_FOR_MODEL } from '../providers/model-turns.js';
import type { Provider, StreamEvent } from '../providers/types.js';
import { rawAdapter } from '../workers/raw.js';
import { standInProvider } from './request-fixture.js';
import { NO_MID_TURN_STOP } from './pause-hold.js';
import { vendorWaiting } from './silence.js';
import { mustBoot, NO_AUTH, rowOf, toolEvent } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import type { AdapterId, Worker, WorkerAdapter, WorkerEvent } from '../workers/adapter.js';
import { fixtureRepo, headSha, until } from '../workers/fixture.js';
import type { Pool } from '../workers/pool.js';
import { CHECKPOINT_PROMPT, emptyCheckpoint, emptyReport, REPORT_PROMPT, type ReportContext } from '../workers/report.js';
import { unjailed } from '../workers/jail.js';
import * as head from '../workers/head.js';
import * as progress from './progress.js';
import * as fileFacts from './file-facts.js';
import { BY_A_RESTART, ranLong } from '../core/words.js';
import { RETAKEN } from '../core/worker-instructions.js';
import { taskMemoryContext } from '../memory/store.js';
import type { Assign } from './assign.js';
import { bootHarness, held, NO_DOORS, recording } from './fixture.js';
import { BACK_ONLINE, type Net } from './offline.js';
import type { Compiler } from './spec-expand.js';
import { createTaskRunner } from './tasks.js';
import { keptTells } from './tell-card.js';

const { FIRST_EVENT_MS } = vi.hoisted(() => ({ FIRST_EVENT_MS: 100 }));
vi.mock('../core/budgets.js', async (importOriginal) => (await import('../core/budgets-fixture.js')).firstEventAt(await importOriginal(), FIRST_EVENT_MS));
const TURN_MS = 800;
const WAIT_MS = 20_000;
const DROPPED = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";

/** What a scripted session says asked for its checkpoint, and the first thing it does on any other turn. */
const CHECKPOINTED: WorkerEvent = { type: 'output', output: emptyCheckpoint({ goal: 'make the proof', remaining: ['finish the proof'] }) };
/** A call with an id, as a stream adapter sends it: its result, by that id, is what ends it. */
const READ = { type: 'tool', id: 'read-a', name: 'Read', input: { file_path: 'a.txt' }, parent: null } as const satisfies WorkerEvent;
const waitForAbort = (signal?: AbortSignal): Promise<unknown> => new Promise((resolve) => { signal?.addEventListener('abort', resolve, { once: true }); });

/** A scripted worker whose every turn is `send`, in the worktree at `cwd`, on the session `id`. */
const adapterOf = (send: (input: string, signal?: AbortSignal, cwd?: string, id?: string) => AsyncGenerator<WorkerEvent>, more: Pick<Worker, 'waitsTurn'> = {}): WorkerAdapter => {
  const nothing = (): Promise<void> => Promise.resolve();
  return { capability: SCRIPTED, spawn: (o) => {
    const stop = new AbortController();
    return { id: o.workerId, capability: SCRIPTED, send: (input, signal) => send(input, signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal]), o.cwd, o.workerId), interrupt: () => { stop.abort(); return Promise.resolve(); }, close: nothing, ...more };
  } };
};

/** A worker held in a running tool, or silent after its result, until it is stopped. */
const outlasts = (sent: string[], working = true): WorkerAdapter =>
  adapterOf(async function* send(input, signal) {
    sent.push(input);
    if (input === CHECKPOINT_PROMPT) {
      await Promise.resolve();
      yield CHECKPOINTED;
      return;
    }
    yield READ;
    if (!working) yield { type: 'result', id: READ.id, tail: 'read', ok: true, lines: ['read'] };
    await waitForAbort(signal);
  });

/** A worker whose first turn loses the network; the turn after it reports. */
const dropsOnce = (sent: string[]): WorkerAdapter =>
  adapterOf(async function* send(input) {
    sent.push(input);
    await Promise.resolve();
    if (sent.length === 1) { yield { type: 'error', message: DROPPED, cause: { kind: 'offline' } }; return; }
    yield toolEvent('Read');
    yield { type: 'output', output: emptyReport({ summary: 'done after the drop' }) };
  });

/** A worker on a local model another conversation holds until `giveBack`: Briefy's own API worker, its server a stand-in
 *  whose model says its first word `slowMs` after it is asked, then reports. */
const T: { back: number; lines: string[] } = { back: 0, lines: [] };
const mark = (what: string): void => { T.lines.push(`${T.back === 0 ? 'before' : `+${String(Date.now() - T.back)}`} ${what}`); };
const shown = (): void => { console.log(`TIMED\n${T.lines.join('\n')}\nTIMED END`); T.lines = []; T.back = 0; };
let beat = Date.now();
setInterval(() => { const late = Date.now() - beat - 20; beat = Date.now(); if (late > 60 && T.back > 0) mark(`loop held ${String(late)} ms`); }, 20).unref();
const onLocalModel = (slowMs = 0, more: Pick<Provider, 'slowToStart'> = {}) => {
  let legs = 0, asked = 0;
  const inputs: string[] = [], heard: (readonly string[])[] = [];
  const provider: Provider = { ...standInProvider(async function* (request): AsyncGenerator<StreamEvent> {
    asked += 1; mark(`asked ${String(asked)}`);
    heard.push(request.messages.flatMap((m) => (m.role === 'user' ? [m.content] : [])));
    await new Promise((resolve) => setTimeout(resolve, slowMs));
    yield { type: 'tool_call', call: { id: 'r1', name: 'report', input: emptyReport({ summary: 'after its turn' }) } };
    yield { type: 'done', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, finish: 'tool', providerTtftMs: null };
  }), local: { server: `http://127.0.0.1:1/v1/${randomUUID()}`, named: (model) => model }, ...more };
  const other = modelTurn(provider, 'qwen3:8b');
  const raw = rawAdapter({ id: 'raw-ollama', model: 'qwen3:8b', window: 100_000, quota: 'plan', open: () => provider });
  const adapter: WorkerAdapter = { capability: SCRIPTED, spawn: (o) => {
    const worker = raw.spawn(o);
    return { ...worker, capability: SCRIPTED, send: async function* (...sent) {
      legs += 1; inputs.push(sent[0]);
      const leg = legs; mark(`leg ${String(leg)} sent`);
      sent[1]?.addEventListener('abort', () => { mark(`leg ${String(leg)} aborted`); }, { once: true });
      for await (const e of worker.send(...sent)) { mark(`leg ${String(leg)} says ${e.type}${e.type === 'retry' ? ` ${e.reason}` : ''}`); yield e; }
      mark(`leg ${String(leg)} over`);
    } };
  } };
  return { adapter, legs: () => legs, asked: () => asked, inputs, heard, giveBack: () => { if (T.back === 0) { T.back = Date.now(); mark('given back'); } givenBack(other); } };
};

/** A network down for `downFor` asks, then up. */
const net = (downFor: number): Net & { readonly asked: () => number } => {
  let asked = 0;
  return { everyMs: 1, asked: () => asked, probe: () => Promise.resolve((asked += 1) > downFor) };
};

/** A daemon on one scripted worker, the task's alerts and failures heard, and task 7 started. */
const started = async (adapter: WorkerAdapter, seam: { readonly turnMs?: number; readonly net?: Net }, mode: 'implement' | 'investigate') => {
  const cwd = await fixtureRepo({ 'a.txt': 'a\n' }, 'base');
  const b = await mustBoot({ adapters: [adapter], ...seam, cwd, db: ':memory:', auth: NO_AUTH, preferred: null, workers: 'cold' });
  const alerts: string[] = [];
  const failed: Stamped[] = [];
  b.bus.subscribe((e) => {
    mark(`bus ${e.type}${e.type === 'task.alert' ? ` ${e.detail.slice(0, 110)}` : ''}`);
    if (e.type === 'task.alert') alerts.push(e.detail);
    if (e.type === 'task.failed') failed.push(e);
  });
  const runner = b.runner;
  if (runner === null) throw new Error('this boot has no runner');
  return { b, alerts, failed, running: runner.run('7', 'keep the proof', mode) };
};

/** Task 7 stopped, the daemon closed: the task's own last word. */
const stopped = async (s: Awaited<ReturnType<typeof started>>): Promise<string> => {
  s.b.tasks.kill('7');
  const outcome = await s.running;
  await s.b.stop();
  return outcome.ok ? '' : outcome.error;
};

/** Task 7 on a local model another conversation holds, once its row says it waits for the model. */
const waitingOnLocalModel = async (slowMs?: number, turnMs = TURN_MS) => {
  const local = onLocalModel(slowMs);
  const s = await started(local.adapter, { turnMs }, 'investigate');
  onTestFinished(async () => { local.giveBack(); s.b.tasks.kill('7'); await s.b.stop(); });
  expect(await until(() => s.alerts.some((line) => line.endsWith(WAITS_FOR_MODEL)), WAIT_MS)).toBe(true);
  return { local, s };
};

const idle = (): Promise<void> => Promise.resolve();
const acquireAt = (repo: string, send: Worker['send']): Pool['acquire'] => () => Promise.resolve(ok({
  taskId: '7', adapter: 'codex-native', mode: 'investigate', model: null, port: 0, warm: false, jail: unjailed(),
  worktree: { path: repo, repo, branch: '', base: headSha(repo) },
  worker: { id: 'stand-in', capability: SCRIPTED, interrupt: idle, close: idle, send },
}));
/** A runner over a stand-in pool and router, every other part held still: the startup and stop cases below. */
const standIn = (h: ReturnType<typeof bootHarness>, o: { readonly acquire: Pool['acquire']; readonly rotate?: Pool['rotate']; readonly rank: Assign['rank']; readonly compile?: Compiler; readonly turnMs?: number }): ReturnType<typeof createTaskRunner> => {
  const pool: Pool = {
    acquire: async (request) => {
      const acquired = await o.acquire(request);
      // The fake pool has no repo filing listener; completion still requires the task's real attachment.
      if (acquired.ok) expect(h.store.updateTask(request.taskId, { repo: h.repo }).ok).toBe(true);
      return acquired;
    }, spares: () => 0, warm: idle, close: idle, park: idle, release: idle,
    rotate: o.rotate ?? (() => Promise.resolve(err('unexpected rotation'))), sessions: () => Promise.resolve([]),
    dial: () => undefined, renamed: (lease) => lease, parked: () => null,
    waitOn: (_lease, answers) => answers, inherit: () => undefined, left: { all: () => undefined, before: () => Promise.resolve(ok(undefined)), start: (_id, work) => work(), letBe: () => undefined },
  };
  const assign: Assign = {
    rank: o.rank, reason: () => '', roles: () => [], modelOn: () => null, policy: () => 'balanced',
    setPolicy: idle, pin: () => ok(''), pins: () => ({}), fitted: idle,
  };
  return createTaskRunner({
    ...h, pool, assign, doors: NO_DOORS, holds: () => 0, limits: () => DEFAULT_LIMITS, turnMs: o.turnMs,
    slots: createSemaphore({ all: () => 1, here: () => 1 }),
    quota: { load: () => 0, reason: () => '', backoff: () => ({ ms: 0, line: '' }), refused: () => false, view: () => ({}) },
    answerer: { answer: () => Promise.resolve(''), ask: () => Promise.resolve(''), gone: () => undefined },
    ...(o.compile === undefined ? {} : { compile: o.compile }),
  });
};

// CI, 2026-11-07: a remainder still compiling when the daemon stopped went on to rank its route, reading its row from
// the shut store (`task-routing.ts routingRow` throws there): an unhandled rejection. A stopped runner starts no attempt.
it('starts no attempt for a run still compiling when the runner stops', async () => {
  const h = bootHarness();
  let compiled = (): void => undefined;
  const away = new Promise<void>((resolve) => { compiled = resolve; });
  let compiling = false;
  const compile: Compiler = async ({ line }) => { compiling = true; await away; return { brief: line, refused: '' }; };
  const rank = vi.fn((): ReturnType<Assign['rank']> => {
    const row = h.store.task('8');
    if (!row.ok) throw row.error;
    return [];
  });
  const runner = standIn(h, { acquire: vi.fn(), rank, compile });
  const running = runner.run('8', 'do the rest', 'implement');
  expect(await until(() => compiling, WAIT_MS)).toBe(true);
  // The queue ranks a task's route before it compiles (`gate.ts`), on the open store; none may come after the stop.
  const ranked = rank.mock.calls.length;
  runner.stop();
  h.store.close();
  compiled();
  expect(await running).toEqual(err(BY_A_RESTART));
  expect(rank).toHaveBeenCalledTimes(ranked);
  expect(await runner.run('9', 'start after shutdown', 'investigate')).toEqual(err(BY_A_RESTART));
});

it('refuses a compile that reads the closed store after the runner stops', async () => {
  const h = bootHarness();
  const read = held(undefined);
  const recorded = recording(h.store);
  const compile: Compiler = async ({ taskId, line }) => {
    await read.call();
    taskMemoryContext(h.store, h.repo, taskId);
    return { brief: line, refused: '' };
  };
  const rank = vi.fn(() => []);
  const acquire = vi.fn();
  const runner = standIn({ ...h, ...recorded }, { acquire, rank, compile });
  const running = runner.run('8', 'do the rest', 'implement');
  expect(await until(() => read.calls() === 1, WAIT_MS)).toBe(true);
  const ranked = rank.mock.calls.length;
  runner.stop();
  const events = recorded.seen.length;
  h.store.close();
  read.land();
  expect(await running).toEqual(err('the spec could not be written: database is not open'));
  expect(recorded.seen).toHaveLength(events);
  expect(rank).toHaveBeenCalledTimes(ranked);
  expect(acquire).not.toHaveBeenCalled();
});

it.each(['brief', 'completion'] as const)('contains a closed-store read during %s in the run Result', async (phase) => {
  const h = bootHarness(await fixtureRepo({ 'a.txt': 'a\n' }, 'base'));
  const recorded = recording(h.store);
  const lapse = held(0);
  const finish = held(undefined);
  let closed = false;
  const lapsed = vi.spyOn(fileFacts, 'lapseChanged').mockImplementation(phase === 'brief' ? lapse.call : () => Promise.resolve(0));
  const following = vi.spyOn(head, 'followHead').mockReturnValue({ stop: phase === 'completion' ? finish.call : idle });
  const watching = vi.spyOn(progress, 'watchProgress').mockReturnValue({ stop: () => undefined, history: () => [] });
  const ingest = vi.spyOn(h.curator, 'ingest');
  const acquire = vi.fn((o: Parameters<Pool['acquire']>[0]) => Promise.resolve(ok({
    worktree: { path: h.repo, repo: h.repo, branch: '', base: 'HEAD' },
    taskId: o.taskId, adapter: o.adapter, mode: o.mode, model: null, port: 0, warm: false, jail: unjailed(),
    worker: {
      id: 'closed-store', capability: SCRIPTED, close: idle, interrupt: idle,
      async *send(): AsyncGenerator<WorkerEvent> { await Promise.resolve(); yield { type: 'output', output: emptyReport({ summary: 'done' }) }; },
    },
  })));
  const runner = standIn({ ...h, ...recorded }, { acquire, rank: () => [{ adapter: 'codex', model: null }] });
  try {
    const running = runner.run('8', 'inspect the proof', 'investigate');
    expect(await until(() => lapse.calls() + finish.calls() === 1, WAIT_MS)).toBe(true);
    // Keep completion live: shutdown deliberately skips settlement.
    if (phase === 'brief') runner.stop();
    h.store.close();
    closed = true;
    lapse.land(); finish.land();
    // A brief that cannot be built ends through the run's own finish, which gives its worker back (`tasks.ts opening`):
    // with the store shut, that finish's read is held as the completion's is — contained in the Result either way.
    expect(await running).toEqual(err('paused database is not open; /resume to continue'));
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(ingest).not.toHaveBeenCalled();
  } finally {
    lapse.land(); finish.land(); runner.stop(); if (!closed) h.store.close();
    lapsed.mockRestore(); following.mockRestore(); watching.mockRestore(); ingest.mockRestore();
  }
});

/** Three routes whose every worker stays silent until it is stopped — but the `answering` route's, which reports at
 *  once, and the `thinking` route's, which thinks aloud and fails with nothing done — and the input each was sent. */
const silentRoutes = (h: ReturnType<typeof bootHarness>, answering?: AdapterId, thinking?: AdapterId): { readonly runner: ReturnType<typeof createTaskRunner>; readonly acquire: ReturnType<typeof vi.fn<Pool['acquire']>>; readonly rotate: ReturnType<typeof vi.fn<Pool['rotate']>>; readonly sent: { readonly adapter: AdapterId; readonly input: string }[]; readonly done: () => void } => {
  const nothing = (): Promise<void> => Promise.resolve();
  const following = vi.spyOn(head, 'followHead').mockReturnValue({ stop: nothing });
  const watching = vi.spyOn(progress, 'watchProgress').mockReturnValue({ stop: () => undefined, history: () => [] });
  const sent: { adapter: AdapterId; input: string }[] = [];
  const acquire = vi.fn<Pool['acquire']>((o) => Promise.resolve(ok({
    taskId: o.taskId, adapter: o.adapter, mode: o.mode, model: null, port: 0, warm: false, jail: unjailed(),
    worktree: { path: '/startup', repo: '/startup', branch: '', base: '' },
    worker: {
      id: `${o.adapter}-${String(sent.length)}`, capability: SCRIPTED,
      close: nothing, interrupt: nothing, startup: () => 'opening worker thread and executor',
      async *send(input: string, signal?: AbortSignal): AsyncGenerator<WorkerEvent> {
        sent.push({ adapter: o.adapter, input });
        if (o.adapter === answering) { yield { type: 'output', output: emptyReport({ summary: 'inspected' }) }; return; }
        if (o.adapter === thinking) { yield { type: 'thinking', subject: 'Reading the task', ended: true }; yield { type: 'error', message: 'the agent exited with code 1' }; return; }
        await waitForAbort(signal);
        yield { type: 'error', message: 'interrupted' };
      },
    },
  })));
  const rotate = vi.fn<Pool['rotate']>(() => Promise.resolve(err('unexpected rotation')));
  const routes = ['codex', 'raw-ollama', 'codex-native'] satisfies readonly AdapterId[];
  const runner = standIn(h, { acquire, rotate, rank: () => routes.map((adapter) => ({ adapter, model: null })) });
  return { runner, acquire, rotate, sent, done: () => { runner.stop(); h.store.close(); following.mockRestore(); watching.mockRestore(); } };
};

it('stops fallthrough after two silent attempts and retains the charge on owner resume', async () => {
  const h = bootHarness();
  const { runner, acquire, rotate, sent, done } = silentRoutes(h);
  try {
    const first = await runner.run('7', 'inspect startup', 'investigate');
    const message = 'paused worker produced no events in 0.1s (no WorkerEvent, including thinking, text, tool or usage); last observed: opening worker thread and executor; cause unknown; startup recovery stopped after two silent attempts; /resume to continue';
    expect(first).toEqual(err(message));
    expect(acquire.mock.calls).toHaveLength(2);
    expect(sent.map((s) => s.adapter)).toEqual(['codex', 'raw-ollama']);
    const retry = h.store.taskRetries('7');
    expect(retry.ok && retry.value.state).toMatchObject({ startup: 1, status: 'failed' });
    expect(rotate).not.toHaveBeenCalled();
    expectNoTaskFailures(h.seen);
  } finally { done(); }
});

// Words handed to an adapter that never answered were taken as spent: the adapter that took the task over was not
// handed them, and its start told a restart nothing was owed. Briefy's own words are in no owner history to read back.
// Where the next adapter answers, it hears them once, and nothing is left owed for a restart to hand on. One that
// thought aloud and then failed with nothing done heard them, but its session is let go: they are owed again.
const WORDS = ['use pnpm', 'the answer is yes'];
it.each([
  { answering: undefined, thinking: undefined, before: [], heard: [], owed: WORDS },
  { answering: 'raw-ollama', thinking: undefined, before: [], heard: [WORDS], owed: undefined },
  { answering: 'raw-ollama', thinking: 'codex', before: [WORDS, { again: WORDS }], heard: [WORDS], owed: undefined },
] as const)('hands what a silent adapter was told to the adapter that takes over, once each (answering: $answering, thinking: $thinking)', async ({ answering, thinking, before, heard, owed }) => {
  const h = bootHarness();
  // Stored as a daemon stores its bus, so a restart's reading of what is owed is read here.
  h.bus.subscribe((e) => void h.store.appendEvent(e));
  // What a restart would hand on the moment an attempt is let go, before the next adapter's start says it again.
  const letGo: (readonly string[] | undefined)[] = [];
  h.bus.subscribe((e) => { if (e.type === 'task.heard' && e.again === true) letGo.push(keptTells(h.store, h.repo).get('7')); });
  expect([h.store.ensureTask('7', 'inspect startup', 'investigate').ok, h.store.updateTask('7', { repo: h.repo }).ok]).toEqual([true, true]);
  const { runner, sent, done } = silentRoutes(h, answering, thinking);
  try {
    expect([runner.tell('7', 'use pnpm').ok, runner.tell('7', 'the answer is yes', 'briefy').ok]).toEqual([true, true]);
    await runner.run('7', 'inspect startup', 'investigate');
    const told = '## from the user\n- use pnpm\n- the answer is yes';
    expect(sent.map((s) => [s.adapter, s.input.split(told).length - 1])).toEqual([['codex', 1], ['raw-ollama', 1]]);
    const events = h.store.events('7', 50, ['task.started', 'task.heard']);
    expect(events.ok && events.value.map((e) => (e.type === 'task.started' ? e.owed : e.type === 'task.heard' ? (e.again === true ? { again: e.words } : e.words) : null))).toEqual([WORDS, ...before, WORDS, ...heard]);
    expect(keptTells(h.store, h.repo).get('7')).toEqual(owed);
    expect(letGo).toEqual(thinking === undefined ? [] : [WORDS]);
  } finally { done(); }
});

it('keeps progress readings and asks for the report contract', async () => {
  const repo = await fixtureRepo({ '.briefy.json': '{"checks":[]}' }, 'base');
  const h = { ...bootHarness(), repo };
  let watched: progress.ProgressOptions | undefined;
  let reporting: ReportContext | undefined, sent = '';
  const watching = vi.spyOn(progress, 'watchProgress').mockImplementation((options) => {
    watched = options;
    return { stop: () => undefined, history: () => [] };
  });
  const runner = standIn(h, {
    rank: () => [{ adapter: 'codex-native', model: null }],
    acquire: acquireAt(repo, async function* (input, _signal, report) {
      reporting = report;
      sent = input;
      await Promise.resolve();
      yield toolEvent('Read');
      watched?.onRow('proof red', 'failure details');
      watched?.onBackwards('proof went backwards', 1, 'failure details');
      watched?.onBackwards('proof went backwards', 2, 'failure details');
      yield { type: 'output', output: emptyReport({ summary: 'progress finished' }) };
    }),
  });
  try {
    const result = await runner.run('7', 'inspect progress', 'investigate');
    expect(result).toMatchObject({ ok: true });
    expect(reporting).toBeUndefined();
    expect(sent).toContain(REPORT_PROMPT);
    expect(h.store.task('7')).toMatchObject({ ok: true, value: { checks: 'proof red', state: 'done' } });
  } finally { runner.stop(); h.store.close(); watching.mockRestore(); }
});

/** A clock that runs only while a turn is silent on purpose: held at any other time, a turn that finishes is not cut for
 *  being slow. */
const silences = (): { readonly waitsTurn: () => boolean; readonly until: (stop?: AbortSignal) => Promise<void> } => {
  let silent = false;
  return { waitsTurn: () => !silent, until: async (stop) => { silent = true; await waitForAbort(stop); silent = false; } };
};

describe('a turn past its clock', () => {
  it('keeps a vendor stall waiting past the turn limit and resumes its checkout in a fresh session', async () => {
    const sessions: string[] = [], inputs: string[] = [], paths: string[] = [];
    let finish = (): void => undefined;
    const released = new Promise<void>((resolve) => { finish = resolve; });
    const adapter: WorkerAdapter = {
      capability: SCRIPTED,
      spawn: (o) => ({
        id: o.workerId, capability: SCRIPTED,
        interrupt: () => Promise.resolve(), close: () => Promise.resolve(),
        vendorWait: () => ({ model: 'stalled-model', since: 0 }),
        // The second turn finishes, so no clock runs for it.
        waitsTurn: () => sessions.length > 1,
        async *send(input, signal) {
          sessions.push(o.workerId); inputs.push(input); paths.push(o.cwd);
          if (sessions.length === 1) {
            await writeFile(join(o.cwd, 'LEFT.md'), 'keep this work\n');
            yield { type: 'retry', reason: 'can’t connect to the API', attempt: 1, of: null, inMs: null };
            await new Promise<void>((resolve) => { signal?.addEventListener('abort', () => { resolve(); }, { once: true }); });
            yield { type: 'error', message: 'interrupted' };
            return;
          }
          yield READ;
          await released;
          yield { type: 'output', output: emptyReport({ summary: await readFile(join(o.cwd, 'LEFT.md'), 'utf8') }) };
        },
      }),
    };
    const s = await started(adapter, { turnMs: TURN_MS }, 'investigate');
    try {
      expect(await until(() => sessions.length > 1 || s.failed.length > 0, WAIT_MS)).toBe(true);
      expect(s.failed).toEqual([]);
      expect(sessions).toHaveLength(2);
      expect(sessions[1]).not.toBe(sessions[0]);
      expect(paths[1]).toBe(paths[0]);
      expect(inputs).not.toContain(CHECKPOINT_PROMPT);
      expect(s.alerts.some((line) => line.includes('vendor') && line.includes('waiting'))).toBe(true);
      // The model is unreachable: the owner is asked, once, whether a task may move to the next model while it is down.
      // With own calls on, the default since 2026-11-16, the worker runs its CLI's own selected model, which is unnamed.
      expect(s.b.asker.pending().filter((q) => q.questionId === 'model-fallback').map((q) => q.text)).toEqual([expect.stringMatching(/^selected model: can’t connect to the API\n/u)]);
      expect(rowOf(s.b, '7')?.state).toBe('running');
      finish();
      const outcome = await s.running;
      expect(outcome.ok && outcome.value.summary).toBe('keep this work\n');
      expect(s.failed).toEqual([]);
    } finally {
      finish();
      s.b.tasks.kill('7');
      await s.b.stop();
    }
  }, 60_000);

  it('leaves a working tool running beyond the turn limit', async () => {
    const sent: string[] = [];
    const s = await started(outlasts(sent), { turnMs: TURN_MS }, 'implement');
    expect(await until(() => sent.length > 0, WAIT_MS)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, TURN_MS * 2));
    expect(sent).toHaveLength(1);
    expect(s.failed).toEqual([]);
    expect(await stopped(s)).not.toContain('timed out');
    // Its words promise nothing: they are the task's only where no checkpoint carried it on (#173).
    expect(ranLong(900_000)).toBe('the turn ran past its 15-minute limit and stopped there — what it changed is still in its worktree');
  }, 60_000);

  // A leg waiting its turn on a local model another conversation holds is not silent: it was cut at the turn limit.
  it('leaves a leg waiting its turn on the model beyond the turn limit, and it goes on in the same session', async () => {
    T.lines = []; T.back = 0;
    const { local, s } = await waitingOnLocalModel();
    await new Promise((resolve) => setTimeout(resolve, TURN_MS * 2));
    expect([local.legs(), local.asked(), s.failed]).toEqual([1, 0, []]);
    local.giveBack();
    const outcome = await s.running;
    shown();
    expect([outcome.ok && outcome.value.summary, local.legs(), local.asked()]).toEqual(['after its turn', 1, 1]);
  }, 60_000);

  // The wait was said as a retry, and once the turn came that news stood: a model slow to its first word was then said
  // to be down, and the owner asked whether the task might move to the next model. The turn limit is far off, so a slow
  // machine cannot end the turn; `silence.test.ts` holds the clock's own look at a wait that ended.
  it('says nothing of the vendor once its turn came, though the model is slow to its first word', async () => {
    const { local, s } = await waitingOnLocalModel(FIRST_EVENT_MS * 3, WAIT_MS);
    local.giveBack();
    const outcome = await s.running;
    expect(outcome.ok && outcome.value.summary).toBe('after its turn');
    expect(s.alerts.filter((line) => vendorWaiting(line) !== null)).toEqual([]);
    expect(s.b.asker.pending().filter((q) => q.questionId === 'model-fallback')).toEqual([]);
  }, 60_000);

  // A server says nothing while it loads the model: the session was ended at the first-event limit and its work begun again.
  it('leaves a leg waiting for the first word of a model that loads past the first-event limit, on its one session', async () => {
    const local = onLocalModel(FIRST_EVENT_MS * 5, { slowToStart: true });
    local.giveBack();
    const s = await started(local.adapter, { turnMs: WAIT_MS }, 'investigate');
    onTestFinished(async () => { s.b.tasks.kill('7'); await s.b.stop(); });
    const outcome = await s.running;
    expect([outcome.ok && outcome.value.summary, local.legs(), local.asked(), s.failed]).toEqual(['after its turn', 1, 1, []]);
  }, 60_000);

  // Nothing stopped a leg waiting its turn: a raw worker's interrupt did nothing, and the wait held the clocks.
  // Its reply said the stop waits for the turn to end, though the stop ends the wait before anything is sent.
  it.each([
    { stop: 'kill', ended: 'killed by you: stopped from the board' },
    { stop: 'pause', ended: 'paused by you; /resume to continue' },
  ] as const)('ends a task stopped by $stop while it waits for the model at once, says so, and never asks the model', async ({ stop, ended }) => {
    const { local, s } = await waitingOnLocalModel();
    const said = s.b.tasks[stop]('7');
    const outcome = await s.running;
    expect([said.ok ? said.value.includes(NO_MID_TURN_STOP) : said.error, outcome.ok ? '' : outcome.error]).toEqual([false, ended]);
    local.giveBack();
    await new Promise((resolve) => setTimeout(resolve, FIRST_EVENT_MS));
    expect(local.asked()).toBe(0);
  }, 60_000);

  // A tell cut the waiting leg before its brief reached the session, so the model heard only the follow-on leg's words.
  it('keeps the brief of a leg cut by a tell while it waits for the model, and the next leg is heard with it', async () => {
    T.lines = []; T.back = 0;
    const { local, s } = await waitingOnLocalModel();
    const said = s.b.tasks.tell('7', 'also look at b');
    expect(said.ok).toBe(true);
    expect(await until(() => local.legs() === 2, WAIT_MS)).toBe(true);
    local.giveBack();
    await s.running;
    shown();
    const [brief, ...rest] = local.inputs;
    expect([local.heard[0]?.[0], local.heard[0]?.length, rest.every((input) => local.heard[0]?.includes(input))]).toEqual([brief, local.inputs.length, true]);
    expect(local.inputs[1]).toContain('also look at b');
  }, 60_000);

  // A completed tool no longer holds the clock; a silent vendor is replaced from the checkout.
  it('replaces a silent session after its tool finished without asking it for a checkpoint', async () => {
    const sent: string[] = [];
    const s = await started(outlasts(sent, false), { turnMs: TURN_MS }, 'implement');
    expect(await until(() => sent.length > 1, WAIT_MS)).toBe(true);
    expect(sent).not.toContain(CHECKPOINT_PROMPT);
    expect(s.failed).toEqual([]);
    expect(await stopped(s)).toContain('killed by you');
  }, 60_000);

  // A tell handed to a session that then fell silent is owed again: the fresh session that goes on from the checkout
  // is handed it once, in `## from the user`, never in its brief's owner history as well.
  it('hands the fresh session what its silent predecessor was handed, once', async () => {
    const sessions: string[] = [], inputs: string[] = [];
    const silence = silences();
    let working = false;
    // An interrupt stops the turn it lands in, and only that one.
    const adapter: WorkerAdapter = { capability: SCRIPTED, spawn: (o) => {
      let turn = new AbortController();
      return { id: o.workerId, capability: SCRIPTED, close: idle, waitsTurn: silence.waitsTurn, interrupt: () => { turn.abort(); return idle(); }, async *send(input, signal) {
        turn = new AbortController();
        const stop = signal === undefined ? turn.signal : AbortSignal.any([signal, turn.signal]);
        sessions.push(o.workerId); inputs.push(input);
        if (input === CHECKPOINT_PROMPT) { yield CHECKPOINTED; return; }
        // The first turn lasts until the tell's interrupt, however slow the run.
        if (inputs.length === 1) { yield READ; working = true; await waitForAbort(stop); return; }
        if (inputs.length <= 3) { await silence.until(stop); return; }
        yield toolEvent('Read');
        yield { type: 'output', output: emptyReport({ summary: 'went on from the checkout' }) };
      } };
    } };
    const s = await started(adapter, { turnMs: TURN_MS }, 'investigate');
    try {
      expect(await until(() => working, WAIT_MS)).toBe(true);
      expect(s.b.runner?.tell('7', 'use pnpm').ok).toBe(true);
      const outcome = await s.running;
      expect(outcome.ok && outcome.value.summary).toBe('went on from the checkout');
      expect(inputs[1]).toBe(CHECKPOINT_PROMPT);
      expect(sessions[3]).not.toBe(sessions[2]);
      expect(inputs.map((input) => input.split('use pnpm').length - 1)).toEqual([0, 0, 1, 1]);
    } finally { await s.b.stop(); }
  }, 60_000);

  /** A worker whose sessions can be taken up again; `turns` says what each turn sent does, in order: goes silent at once,
   *  works and then goes silent, is refused by the vendor, or finishes. `takes`: whether its adapter takes a session up. */
  const retakes = (turns: readonly ('silent' | 'works, then silent' | 'refused' | 'done')[], o: { readonly takes?: boolean } = {}) => {
    const spawned: { readonly id: string; readonly kept: string | undefined }[] = [], sent: { readonly id: string; readonly input: string }[] = [];
    const adapter: WorkerAdapter = { capability: SCRIPTED, spawn: (w) => {
      spawned.push({ id: w.workerId, kept: w.kept?.session });
      const stop = new AbortController(), session = `session of ${w.workerId}`, silence = silences();
      return {
        id: w.workerId, capability: SCRIPTED, close: idle, waitsTurn: silence.waitsTurn, interrupt: () => { stop.abort(); return idle(); },
        kept: () => ({ home: w.cwd, cwd: w.cwd, session }), ...(w.kept === undefined || o.takes === false ? {} : { resumed: w.kept.session }),
        async *send(input, signal) {
          const does = turns[sent.push({ id: w.workerId, input }) - 1] ?? 'done';
          if (does === 'refused') { yield { type: 'error', message: 'No conversation found with session ID' }; return; }
          if (does !== 'silent') yield toolEvent('Read');
          if (does === 'done') { yield { type: 'output', output: emptyReport({ summary: 'went on' }) }; return; }
          // The tool's result is in: nothing holds the clock but the silence that follows.
          yield { type: 'text', text: 'looking' };
          await silence.until(signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal]));
        },
      };
    } };
    return { adapter, spawned, sent };
  };
  /** The run to its end: whose session each worker that ran took up — which of them, from 0 — and what each turn was sent. */
  const retaken = async (r: ReturnType<typeof retakes>) => {
    const s = await started(r.adapter, { turnMs: TURN_MS }, 'investigate'), outcome = await s.running;
    await s.b.stop();
    const used = r.spawned.filter((w) => r.sent.some((t) => t.id === w.id)), from = used.map((w) => (w.kept === undefined ? null : used.findIndex((x) => `session of ${x.id}` === w.kept)));
    return { summary: outcome.ok ? outcome.value.summary : outcome.error, failed: s.failed, from, first: r.sent[0]?.input ?? '', inputs: r.sent.map((t) => t.input) };
  };

  // Fifteen quiet minutes cost a worker its whole conversation: the next one started from the checkout and the brief.
  it('takes up the conversation of a session that went silent, told what happened and not the brief again', async () => {
    const got = await retaken(retakes(['works, then silent', 'done']));
    expect([got.summary, got.failed, got.from]).toEqual(['went on', [], [null, 0]]);
    expect(got.inputs[1]).toContain(RETAKEN);
    expect(got.inputs[1]).not.toContain(REPORT_PROMPT);
  }, 60_000);

  it('takes it up once for each silence: silent again with nothing done, the next worker starts anew on the whole brief', async () => {
    const got = await retaken(retakes(['works, then silent', 'silent', 'done']));
    expect([got.summary, got.failed, got.from]).toEqual(['went on', [], [null, 0, null]]);
    expect([got.inputs[2]?.includes(RETAKEN), got.inputs[2]?.includes(REPORT_PROMPT)]).toEqual([false, true]);
  }, 60_000);

  it('takes it up again after a conversation that worked before it went silent a second time', async () => {
    const got = await retaken(retakes(['works, then silent', 'works, then silent', 'done']));
    expect([got.summary, got.from]).toEqual(['went on', [null, 0, 1]]);
  }, 60_000);

  it('starts anew where the vendor refuses the conversation, and the task does not fail on it', async () => {
    const got = await retaken(retakes(['works, then silent', 'refused', 'done']));
    expect([got.summary, got.failed, got.from]).toEqual(['went on', [], [null, 0, null]]);
  }, 60_000);

  it('hands the whole brief to a worker whose adapter did not take the conversation up', async () => {
    const got = await retaken(retakes(['works, then silent', 'done'], { takes: false }));
    expect([got.summary, got.inputs[1]?.includes(RETAKEN), got.inputs[1]?.includes(REPORT_PROMPT)]).toEqual(['went on', false, true]);
  }, 60_000);

  // The ask the CLI's turn cap leads to goes to the same session; where the vendor stalls that ask too, the task waited
  // on a checkpoint that could not come and failed with its work in the worktree (#2585, #2624, #2572).
  it('goes on from its checkout in a fresh session where the checkpoint ask itself stalls', async () => {
    const sessions: string[] = [], inputs: string[] = [], silence = silences();
    const adapter = adapterOf(async function* send(input, signal, _cwd, id = '') {
      sessions.push(id); inputs.push(input);
      if (inputs.length === 1) { yield { type: 'error', message: 'error_max_turns' }; return; }
      if (input === CHECKPOINT_PROMPT) { await silence.until(signal); return; }
      yield toolEvent('Read');
      yield { type: 'output', output: emptyReport({ summary: 'finished from the checkout' }) };
    }, { waitsTurn: silence.waitsTurn });
    const s = await started(adapter, { turnMs: TURN_MS }, 'investigate');
    const outcome = await s.running;
    await s.b.stop();
    expect(inputs[1]).toBe(CHECKPOINT_PROMPT);
    expect(sessions[2]).not.toBe(sessions[1]);
    expect(s.failed).toEqual([]);
    expect(outcome.ok && outcome.value.summary).toBe('finished from the checkout');
  }, 60_000);
});

describe('the internet drops mid-turn', () => {
  it('waits, says so, and carries on in the same session when it is back — the task never fails', async () => {
    const sent: string[] = [];
    const down = net(3);
    const s = await started(dropsOnce(sent), { net: down }, 'investigate');
    const outcome = await s.running;
    await s.b.stop();
    expect(sent[1]).toBe(`${BACK_ONLINE}\n\nCurrent task request:\nkeep the proof`);
    expect(down.asked()).toBe(4);
    expect(s.alerts.some((line) => line.startsWith('offline since'))).toBe(true);
    expect(s.alerts).toContain('online again — carrying on');
    expect(s.failed).toEqual([]);
    expect(outcome.ok).toBe(true);
  }, 60_000);

  it('a task stopped while it waits stops', async () => {
    const s = await started(dropsOnce([]), { net: net(Number.POSITIVE_INFINITY) }, 'investigate');
    expect(await until(() => s.alerts.some((line) => line.startsWith('offline since')), WAIT_MS)).toBe(true);
    expect(await stopped(s)).toContain('killed by you');
  }, 60_000);
});
