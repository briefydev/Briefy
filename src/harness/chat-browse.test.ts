// A chat's browser goal on a borrowed worker: one lease from the folder's pool, its usage booked to the chat turn, and
// everything given back however the drive ends — with no browser, model or account.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { GOAL } from '../core/budgets.js';
import { admission, type Start } from '../core/pressure.js';
import { createSemaphore } from '../core/semaphore.js';
import { toolCtx } from '../tools/fixture.js';
import { chatHands } from '../tools/hands.js';
import { TOO_LATE } from '../drive/person-wait.js';
import { workerDrive } from '../drive/worker.js';
import { SCRIPTED } from '../evals/scripted.js';
import { seedStore } from '../memory/fixture.js';
import { claimNativeAssignment, type NativeAssignment } from '../memory/task-owner.js';
import type { SpawnOptions, Worker, WorkerEvent } from '../workers/adapter.js';
import { answerAsk } from '../workers/browser-asks.js';
import { goalToolReply, runBrowserTool, type BrowserAccess, type BrowserReply } from '../workers/browser-tool.js';
import { tempRepo } from '../workers/fixture.js';
import { jailForCheckout } from '../workers/jail.js';
import type { Leased, Pool } from '../workers/pool.js';
import { createAsker } from './ask.js';
import { browseRefusal, chatBrowseOn, type BrowseWorkers } from './chat-browse.js';
import { forCall } from './dispatch.js';
import { nativeSessionRevision } from './native-authority.js';
import { git } from './task-fixture.js';

const replyText = (reply: BrowserReply | undefined): string => reply?.content.flatMap((p) => p.type === 'text' ? [p.text] : []).join('\n') ?? '';

const WEEK_MS = 604_800_000;

/** A worker that answers each decision of a drive, and the pool, slots and browser tool a chat borrows it through. */
const browseRig = (o: { readonly capability: Partial<Worker['capability']> & Pick<Worker['capability'], 'id'> }) => {
  const store = seedStore([]);
  const bus = createBus();
  onTestFinished(() => { store.close(); });
  const image = Buffer.from('the control').toString('base64');
  const plan = JSON.stringify({ steps: [{ step: 'click', ref: 'e1', outcome: 'the requested change, safe to proceed' }] });
  const drive = workerDrive();
  const access: BrowserAccess = { session: () => Promise.resolve(null), goals: () => null, device: () => null, gate: () => null, worker: () => drive };
  const capability = { ...SCRIPTED, ...o.capability };
  const tool = async (input: Parameters<typeof runBrowserTool>[1]): Promise<BrowserReply> =>
    capability.hostsTools === true ? runBrowserTool(access, input) : goalToolReply(await answerAsk(access, { hands: 'browser', kind: 'act', text: JSON.stringify(input) }));
  const requests: BrowserReply[] = [];
  const turn = vi.fn(async (input: string, signal: AbortSignal): Promise<Result<void, string>> => {
    expect(input).toContain('Continue the drive for this task in this same session');
    expect(signal.aborted).toBe(false);
    let reply: BrowserReply = input.includes('action "pending"') ? await tool({ action: 'pending' }) : { content: [{ type: 'text', text: input }] };
    for (;;) {
      const text = replyText(reply);
      const decision = /decision "(\d+)"/u.exec(text)?.[1];
      if (decision === undefined) return reply.isError === true ? err(text) : ok(undefined);
      requests.push(reply);
      const answer = reply.content.some((p) => p.type === 'image') ? 'Add' : text.includes('You judge whether a goal') ? '{"pass":true,"reason":"the page shows milk"}' : plan;
      reply = await tool({ action: 'answer', decision, text: answer });
    }
  });
  /** Each side worker's end, `task:worker`: the crew drops it on this alone. */
  const ended: string[] = [];
  bus.subscribe((e) => { if (e.type === 'worker.ended') ended.push(`${e.taskId}:${e.workerId}`); });
  const worker: Worker = {
    id: 'side-worker', capability,
    close: () => Promise.resolve(), interrupt: () => Promise.resolve(),
    send: async function* (input, signal): AsyncGenerator<WorkerEvent> {
      if (signal === undefined) throw new Error('the send has no signal to stop it');
      yield { type: 'tool', name: 'browser', input: { action: 'pending' }, id: 'decision', parent: null };
      const done = await turn(input, signal);
      yield { type: 'usage', usage: { input: 31, output: 7, cacheRead: 4, cacheWrite: 0 }, contextTokens: 42, costUsd: 0, model: 'browse-test', window: 1000 };
      if (!done.ok) yield { type: 'error', message: done.error };
    },
  };
  const lease: Leased = { worker, adapter: capability.id, taskId: null, mode: 'browse', model: null, worktree: { repo: '/repo', path: '/repo/task', branch: 'briefy/side', base: 'main' }, jail: jailForCheckout('off', '/repo/task', { writable: [], guarded: [] }), port: 0, warm: true };
  const env = {
    pool: { acquire: vi.fn((p: Parameters<Pool['acquire']>[0]): Promise<Result<Leased, string>> => Promise.resolve(ok({ ...lease, taskId: p.taskId }))), release: vi.fn(() => Promise.resolve()) },
    slots: { ...createSemaphore({ all: () => 1, here: () => 1 }), take: vi.fn(() => Promise.resolve()), release: vi.fn(), cancel: vi.fn(() => false) },
    limits: { holds: () => 8, slowed: () => '' },
    browsers: { accessFor: vi.fn(() => access), close: vi.fn(() => Promise.resolve()), bind: vi.fn((): Result<void, string> => ok(undefined)) },
    assign: { rank: vi.fn(() => [{ adapter: capability.id, model: null }]) },
    adapters: () => [{ capability, spawn: () => worker }], bus,
    channels: vi.fn((): Pick<SpawnOptions, 'onPermission' | 'onAsk'> => ({ onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') })),
  } satisfies BrowseWorkers;
  return { store, bus, worker, turn, requests, image, ended, env };
};

/** Keep the rig's other pool operations while a case supplies how its browse lease is acquired. */
const withAcquire = (r: ReturnType<typeof browseRig>, acquire: Pool['acquire']) => ({
  ...r.env, pool: { ...r.env.pool, acquire: vi.fn(acquire) },
});

describe('a chat drive on the browse lease', () => {
  it.each([false, true])('owns and binds native chat browsing through retirement (cleanup fails: %s)', async (cleanupFails) => {
    const r = browseRig({ capability: { ...SCRIPTED, id: 'codex-native' } });
    r.env.browsers.bind.mockImplementation(() => err('this card already holds browser work'));
    const line = 'search one-way flights from Zürich to London';
    const request = r.store.takeRequest('/repo', 'native-chat', line);
    if (!request.ok) throw request.error;
    let assignment: NativeAssignment | undefined;
    let id = '';
    const tune = vi.fn(() => Promise.resolve());
    const send = vi.fn<Worker['send']>(async function* (input, signal, report, options) {
      expect(options?.nativeRequest?.current()).toEqual(ok(options?.nativeRequest?.expected));
      expect(options?.nativeRequest?.expected).not.toBe('');
      yield* r.worker.send(input, signal, report, options);
    });
    const env = withAcquire(r, async (claim) => {
      id = claim.taskId;
      const owned = claimNativeAssignment({ store: r.store, bus: r.env.bus }, id);
      if (!owned.ok) return owned;
      assignment = owned.value;
      expect(nativeSessionRevision(r.store, id)).toEqual(ok(0));
      const acquired = await r.env.pool.acquire(claim);
      return acquired.ok ? ok({ ...acquired.value, worker: { ...acquired.value.worker, send, tune } }) : acquired;
    });
    env.pool.release = vi.fn(() => {
      if (cleanupFails) { assignment?.failed(); return Promise.reject(new Error('native retirement unconfirmed')); }
      assignment?.closing(); assignment?.retired(); return Promise.resolve();
    });
    const run = chatBrowseOn({ repo: '/repo', store: r.store, effort: () => 'high' }, env)({ turnId: 'native-chat', line, parentRequest: { repo: '/repo', ref: 'native-chat', at: request.value.request.at }, signal: new AbortController().signal });
    const result = await run((drive) => drive.once('Plan a page', 100));
    expect(result.ok).toBe(!cleanupFails);
    expect(send).toHaveBeenCalledTimes(1);
    expect(tune).toHaveBeenCalledExactlyOnceWith({ effort: 'high' });
    expect(env.pool.release).toHaveBeenCalledTimes(1);
    expect(env.browsers.bind).toHaveBeenCalledTimes(0);
    const row = r.store.task(id);
    if (!row.ok || row.value === null) throw new Error('native chat request evidence was lost');
    expect(row.value.brief).toBe(line);
    expect(row.value.stopReason).not.toBe('');
    expect(Boolean(row.value.ownerToken)).toBe(cleanupFails);
  });

  it('removes its synthetic branch after releasing the browse lease', async () => {
    const r = browseRig({ capability: { id: 'codex' } });
    const alerts: string[] = [];
    r.bus.subscribe((event) => {
      if (event.type === 'task.alert' && event.kind === 'reclaim') alerts.push(event.detail);
    });
    const repo = await tempRepo();
    let checkout = '/repo/task';
    const env = withAcquire(r, async (claim) => {
      git(repo, ['branch', claim.branch]);
      const acquired = await r.env.pool.acquire(claim);
      return acquired.ok ? ok({ ...acquired.value, worktree: { ...acquired.value.worktree, repo, branch: claim.branch, path: checkout } }) : acquired;
    });
    const run = chatBrowseOn({ repo, store: r.store }, env)({ turnId: 'branch-chat' });
    expect(await run(() => Promise.resolve(ok('done')))).toEqual(ok('done'));
    expect(env.pool.release).toHaveBeenCalledTimes(1);
    expect(git(repo, ['branch', '--list', 'briefy/chat-*']).trim()).toBe('');
    checkout = join(repo, 'retained');
    mkdirSync(checkout);
    const retained = chatBrowseOn({ repo, store: r.store }, env)({ turnId: 'retained-chat' });
    expect(await retained(() => Promise.resolve(ok('done')))).toEqual(ok('done'));
    expect(alerts).toEqual([expect.stringContaining('checkout still holds work')]);
    expect(env.pool.release).toHaveBeenCalledTimes(2);
    expect(git(repo, ['branch', '--list', 'briefy/chat-*']).trim()).toMatch(/^briefy\/chat-/u);
    // A release that throws still ends its worker in the crew, and says why on the alert.
    r.env.pool.release.mockRejectedValueOnce(new Error('pool closed'));
    const unreleased = chatBrowseOn({ repo, store: r.store }, env)({ turnId: 'unreleased-chat' });
    expect(await unreleased(() => Promise.resolve(ok('done')))).toEqual(ok('done'));
    expect(alerts.at(-1)).toBe('chat browse cleanup failed: pool closed');
    expect(new Set(r.ended).size).toBe(3);
    expect(r.ended).toHaveLength(3);
  });

  it('holds a browser goal in a session of its own, with no worker, at the user’s effort or else low', async () => {
    const r = browseRig({ capability: { id: 'codex' } }), held: unknown[] = [];
    const sessions: NonNullable<BrowseWorkers['sessions']> = { stop: () => Promise.resolve(), takesTask: () => false, takes: (adapter) => adapter === 'codex', hold: (goal, work) => { held.push(['turnId' in goal ? goal.turnId : 'a task', goal.model, goal.effort]); return work(workerDrive()); } };
    for (const effort of [null, 'medium'] as const) {
      const run = chatBrowseOn({ repo: '/repo', store: r.store, effort: () => effort }, { ...r.env, sessions })({ turnId: 'alone' });
      expect(await run(() => Promise.resolve(ok('done')), undefined, undefined, { talks: true })).toEqual(ok('done'));
    }
    expect(held).toEqual([['alone', null, 'low'], ['alone', null, 'medium']]);
    expect(r.env.pool.acquire).toHaveBeenCalledTimes(0);
    // A phone goal is asked decision by decision, which a worker answers.
    await chatBrowseOn({ repo: '/repo', store: r.store }, { ...r.env, sessions })({ turnId: 'phone', signal: new AbortController().signal })((drive) => drive.once('Plan a page', 100));
    expect(r.env.pool.acquire).toHaveBeenCalledTimes(1);
  });

  it('gives a goal to the chat’s own model first, at the effort chosen or its own, and to a worker where it hands it on', async () => {
    const r = browseRig({ capability: { id: 'raw-openai' } }), held: unknown[] = [];
    const sessions: NonNullable<BrowseWorkers['sessions']> = {
      stop: () => Promise.resolve(), takesTask: () => false, takes: () => false, hold: () => Promise.resolve(err('not asked')),
      chats: () => ({ adapter: 'the-chat', model: 'gpt-x', hold: (goal, effort, work, otherwise) => { held.push([goal.turnId, effort]); return effort === null ? work(workerDrive()) : otherwise(); } }),
    };
    const goalAt = (effort: 'high' | null) => chatBrowseOn({ repo: '/repo', store: r.store, effort: () => effort }, { ...r.env, sessions })({ turnId: 'own' })(() => Promise.resolve(ok('done')), undefined, undefined, { talks: true });
    // No worker here can browse, which the chat's own model does not need.
    expect(await goalAt(null)).toEqual(ok('done'));
    const handedOn = await goalAt('high');
    expect(handedOn.ok ? '' : handedOn.error).toContain('no browse worker');
    expect(held).toEqual([['own', null], ['own', 'high']]);
    // A worker that cannot browse itself still names the model, where a session holds its goals.
    const onKey: typeof sessions = { ...sessions, chats: () => null, takes: (adapter) => adapter === 'raw-openai', hold: (goal, work) => { held.push('turnId' in goal ? goal.adapter : 'a task'); return work(workerDrive()); } };
    expect(await chatBrowseOn({ repo: '/repo', store: r.store }, { ...r.env, sessions: onKey })({ turnId: 'key' })(() => Promise.resolve(ok('done')), undefined, undefined, { talks: true })).toEqual(ok('done'));
    expect(held.at(-1)).toBe('raw-openai');
    expect([r.env.slots.release.mock.calls.length, r.env.pool.acquire.mock.calls.length]).toEqual([3, 0]);
  });

  it('answers planner, cheap and screenshot decisions on one image-capable worker and books the chat turn', async () => {
    const r = browseRig({ capability: { id: 'codex' } });
    const before = r.store.tasks();
    const run = chatBrowseOn({ repo: '/repo', store: r.store }, r.env)({ turnId: 't42', signal: new AbortController().signal });
    const image = { mediaType: 'image/png' as const, data: r.image };
    const result = await run(async (drive) => {
      const plan = await drive.once('Plan a page', 100);
      const validation = await drive.once('You judge whether a goal held', 100);
      const eye = await drive.zoom('Name the screenshot', image, 100);
      return plan.ok && validation.ok && eye.ok ? ok([plan.value, validation.value, eye.value]) : err('drive decisions failed');
    });
    expect(result).toEqual(ok([expect.stringContaining('"steps"'), '{"pass":true,"reason":"the page shows milk"}', 'Add']));
    expect(r.requests.map((reply) => reply.content.some((part) => part.type === 'image'))).toEqual([false, false, true]);
    expect(r.env.pool.acquire).toHaveBeenCalledTimes(1);
    const claim = r.env.pool.acquire.mock.calls[0]?.[0];
    expect(claim?.mode).toBe('browse');
    expect(claim?.taskId).toMatch(/^chat-/u);
    expect(r.env.pool.release).toHaveBeenCalledTimes(1);
    expect(r.ended).toEqual([`${claim?.taskId ?? ''}:side-worker`]);
    expect(r.env.browsers.close).toHaveBeenCalledTimes(1);
    expect(r.env.slots.release).toHaveBeenCalledTimes(1);
    expect(r.store.tasks()).toEqual(before);
    const usage = r.store.usage({ path: 'chat-browse:t42' });
    expect(usage.ok && usage.value.map((row) => [row.taskId, row.workerId, row.input, row.toolCalls])).toEqual([[null, 'side-worker', 31, 1]]);
  });

  /** A goal that takes one decision, on a worker whose turn goes on after it unless it is ended. */
  const oneDecision = (o: { readonly reports: boolean; readonly onEnd?: () => Promise<void>; readonly keeps?: boolean }) => {
    const r = browseRig({ capability: { id: 'codex', hostsTools: true, ...(o.keeps === false ? {} : { interruptedUsage: true }) } });
    const cut = Promise.withResolvers<string>(), heard: string[] = [];
    const interrupt = vi.fn(async () => { await o.onEnd?.(); cut.resolve('ended'); });
    const send: Worker['send'] = async function* (input, signal): AsyncGenerator<WorkerEvent> {
      const reply = runBrowserTool(r.env.browsers.accessFor(), { action: 'answer', decision: /decision "(\d+)"/u.exec(input)?.[1] ?? '', text: 'the plan' });
      signal?.addEventListener('abort', () => { cut.resolve('stopped'); }, { once: true });
      heard.push(await Promise.race([cut.promise, reply.then(replyText)]));
      if (o.reports) yield { type: 'usage', usage: { input: 31, output: 7, cacheRead: 4, cacheWrite: 0 }, contextTokens: 42, costUsd: 0, model: 'browse-test', window: 1000 };
      if (heard[0] !== 'The drive finished; return to the task.') yield { type: 'error', message: 'error_during_execution: interrupted' };
    };
    const env = withAcquire(r, async (claim) => {
      const acquired = await r.env.pool.acquire(claim);
      return acquired.ok ? ok({ ...acquired.value, worker: { ...acquired.value.worker, send, interrupt } }) : acquired;
    });
    const start = (signal = new AbortController().signal) => chatBrowseOn({ repo: '/repo', store: r.store }, env)({ turnId: 'one-goal', signal })((drive) => drive.once('Plan a page', 100));
    const booked = (): unknown => { const rows = r.store.usage({ path: 'chat-browse:one-goal' }); return rows.ok && rows.value.map((row) => [row.input, row.cacheKnown ?? true]); };
    return { start, booked, heard, interrupt };
  };

  it.each([
    ['its usage said', { reports: true }, [[31, true]]],
    ['no usage said, which is booked as unknown', { reports: false }, [[0, false]]],
  ] as const)('ends the worker’s turn once the goal has its result: %s', async (_, o, rows) => {
    const g = oneDecision(o);
    expect(await g.start()).toEqual(ok('the plan'));
    expect(g.heard).toEqual(['ended']);
    expect(g.booked()).toEqual(rows);
  });

  it('lets a worker end its own turn where one cut short would lose its usage', async () => {
    const g = oneDecision({ reports: true, keeps: false });
    expect(await g.start()).toEqual(ok('the plan'));
    expect(g.heard).toEqual(['The drive finished; return to the task.']);
    expect(g.interrupt).not.toHaveBeenCalled();
    expect(g.booked()).toEqual([[31, true]]);
  });

  it('keeps a finished goal’s result through a stop of the chat’s turn', async () => {
    const chat = new AbortController();
    const g = oneDecision({ reports: true, onEnd: () => { chat.abort(); return Promise.resolve(); } });
    expect(await g.start(chat.signal)).toEqual(ok('the plan'));
    expect(g.booked()).toEqual([[31, true]]);
  });

  it('stops a worker that does not take the end, and keeps the result', async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const asked = Promise.withResolvers<undefined>();
    const g = oneDecision({ reports: false, onEnd: () => { asked.resolve(undefined); return new Promise(() => undefined); } });
    const result = g.start();
    await asked.promise;
    await vi.runAllTimersAsync();
    expect(await result).toEqual(ok('the plan'));
    expect(g.heard).toEqual(['stopped']);
    expect(g.booked()).toEqual([[0, false]]);
  });

  it('reports a failed chat usage write to the originating call', async () => {
    const r = browseRig({ capability: { id: 'codex' } });
    const store = { ...r.store, addUsage: () => err(new Error('ledger unavailable')) };
    const run = chatBrowseOn({ repo: '/repo', store }, r.env)({ turnId: 'unbooked-chat', signal: new AbortController().signal });
    expect(await run((drive) => drive.once('Plan a page', 100))).toEqual(err('cannot count chat browse usage: ledger unavailable'));
    expect(r.env.pool.release).toHaveBeenCalledTimes(1);
    expect(r.ended).toEqual([expect.stringMatching(/^chat-[\da-f-]+:side-worker$/u)]);
  });

  it('stops the continuation and releases its lease when its chat turn is canceled', async () => {
    const r = browseRig({ capability: { id: 'codex' } });
    const cut = new AbortController();
    let started = (): void => undefined;
    const asked = new Promise<void>((resolve) => {
      started = (): void => { resolve(); };
    });
    r.turn.mockImplementationOnce((_input, signal) => new Promise((resolve) => {
      started();
      signal.addEventListener('abort', () => { resolve(err('worker stopped')); }, { once: true });
    }));
    const run = chatBrowseOn({ repo: '/repo', store: r.store }, r.env)({ turnId: 't43', signal: cut.signal });
    const result = run((drive) => drive.once('Plan a page', 100));
    await asked;
    cut.abort();
    expect((await result).ok).toBe(false);
    expect([r.env.pool.release.mock.calls.length, r.env.browsers.close.mock.calls.length]).toEqual([1, 1]);
    expect(r.ended).toEqual([expect.stringMatching(/^chat-[\da-f-]+:side-worker$/u)]);
  });

  it('removes a canceled chat drive from the worker slot queue before claiming a lease', async () => {
    const r = browseRig({ capability: { id: 'codex' } });
    const cut = new AbortController();
    const queue = createSemaphore({ all: () => 1, here: () => 1 });
    await queue.take('occupied', '/repo');
    const env = {
      ...r.env,
      slots: {
        ...queue,
        take: vi.fn((...args: Parameters<typeof queue.take>) => queue.take(...args)),
        release: vi.fn((...args: Parameters<typeof queue.release>) => { queue.release(...args); }),
        cancel: vi.fn((id: string) => queue.cancel(id)),
      },
    };
    const run = chatBrowseOn({ repo: '/repo', store: r.store }, env)({ turnId: 'queued-chat', signal: cut.signal });
    const result = run((drive) => drive.once('Plan a page', 100));
    expect(queue.state().waiting).toBe(1);
    cut.abort();
    expect(await result).toEqual(err('the originating turn stopped'));
    expect(env.slots.cancel).toHaveBeenCalledTimes(1);
    expect(queue.state().waiting).toBe(0);
    expect(env.pool.acquire).toHaveBeenCalledTimes(0);
    expect(r.ended).toEqual([]);
    expect(env.slots.release).toHaveBeenCalledTimes(0);
    queue.release('/repo', 'occupied');
  });

  /** One worker's place in all: a chat's browser goal in repository A holds it, and `raise` puts up the goal's card. */
  const carded = async (raise: (h: { readonly ask: () => Promise<string>; readonly workerAsk: () => Promise<string> }) => Promise<string>) => {
    const r = browseRig({ capability: { id: 'codex' } });
    const slots = createSemaphore({ all: () => 1, here: () => 1 });
    const asker = createAsker(r.bus);
    const up = new Promise<string>((resolve) => { r.bus.subscribe((e) => { if (e.type === 'question.asked') resolve(e.questionId); }); });
    const drive = chatBrowseOn({ repo: '/a', store: r.store }, { ...r.env, slots })({ turnId: 'carded-chat' });
    const call = forCall({ ...toolCtx(), bus: r.bus, drive, ask: (text, options, extra) => asker.ask(text, options, extra) }, 'call-1');
    const answers = ['allow', 'deny'];
    const goal = chatHands(call, async () => ok(await raise({
      ask: () => call.ask('Send the form?', answers),
      workerAsk: () => asker.ask('Open the site?', answers, { taskId: r.env.pool.acquire.mock.calls[0]?.[0].taskId ?? '' }),
    })));
    return { slots, asker, goal, card: await up };
  };

  it.each([['the goal’s own card', 'ask'], ['its worker’s card', 'workerAsk']] as const)('lets a build in another repository start while %s is open, and goes on at once when it is answered', async (_, by) => {
    const { slots, asker, goal, card } = await carded((h) => h[by]());
    const build = slots.take('5', '/b');
    expect(slots.state()).toMatchObject({ taken: 1, waiting: 0 });
    await build;
    asker.answer(card, 'allow');
    expect(slots.state().taken).toBe(2);
    expect(await goal).toEqual(ok('allow'));
    expect(slots.state().taken).toBe(1);
  });

  it('gives its place back once where it ends with its card still open', async () => {
    const { slots, goal } = await carded((h) => { void h.ask(); return Promise.resolve('ended'); });
    await slots.take('5', '/b');
    expect(await goal).toEqual(ok('ended'));
    const next = slots.take('6', '/b');
    expect(slots.state()).toMatchObject({ taken: 1, waiting: 1 });
    slots.release('/b', '5');
    await next;
  });

  /** A chat goal on a machine whose memory holds one worker, and that one at work. */
  const heldByMemory = async () => {
    const r = browseRig({ capability: { id: 'codex' } });
    const slots = createSemaphore({ all: () => 4, here: () => 4, memory: { budget: () => 1, cost: () => 1 } });
    await slots.take('4', '/repo');
    const memory = { free: 21 };
    const env = { ...r.env, slots, limits: { holds: () => 8, slowed: () => `memory ${String(memory.free)}% free` } };
    const said: string[] = [];
    const drive = chatBrowseOn({ repo: '/repo', store: r.store }, env)({ turnId: 'held-chat', signal: new AbortController().signal });
    return { r, slots, memory, said, start: (work: Parameters<typeof drive<number>>[0], by?: number) => drive(work, (line) => { said.push(line); }, undefined, { by }) };
  };

  it('borrows no worker on a key the user did not choose, and names the choice', async () => {
    const r = browseRig({ capability: { id: 'codex' } });
    const onKey = () => ({ role: 'worker' as const, model: 'codex with a key', by: 'detected default' as const, why: 'codex would be billed to your key' });
    const drive = chatBrowseOn({ repo: '/repo', store: r.store }, { ...r.env, assign: { ...r.env.assign, onKey } })({ turnId: 'keyed-chat', signal: new AbortController().signal });
    expect(await drive(() => Promise.resolve(ok(1)), () => undefined)).toEqual(err('codex would be billed to your key: `/role worker codex` chooses it'));
    expect(r.env.pool.acquire).not.toHaveBeenCalled();
  });

  it('says what holds a waiting goal, again when that changes, and that it starts', async () => {
    const h = await heldByMemory();
    const result = h.start(() => Promise.resolve(ok(1)));
    expect(h.said).toEqual(['queued · next for a slot · slowed: memory 21% free']);
    const moved = (): void => { h.r.bus.emit({ type: 'wip.changed', taken: 1, waiting: 1, limit: 1 }); };
    moved();
    expect(h.said).toHaveLength(1);
    h.memory.free = 20;
    moved();
    expect(h.said.slice(1)).toEqual(['queued · next for a slot · slowed: memory 20% free']);
    h.slots.release('/repo', '4');
    expect(await result).toEqual(ok(1));
    expect(h.said.slice(2)).toEqual(['starting']);
    moved();
    expect(h.said).toHaveLength(3);
  });

  /** A plan spent ahead of its week, which leaves tasks one place, and that place taken in another repository. */
  const pacedPlan = async () => {
    const r = browseRig({ capability: { id: 'codex' } });
    const now = Date.now();
    const quota = [{ adapter: 'codex', status: 'allowed', utilization: 0.9, resetsAt: now + WEEK_MS, window: 'seven_day', heardAt: now }] as const;
    const met = (start?: Start) => admission(4, { quota, now }, start);
    const slots = createSemaphore({ all: (start) => met(start).cap, here: () => 4 });
    await slots.take('4', '/other', 'build', () => ({ adapter: 'codex' }));
    const said: string[] = [];
    const goal = (line?: string) => chatBrowseOn({ repo: '/repo', store: r.store }, { ...r.env, slots, limits: { holds: () => 8, slowed: (start) => met(start).why } })({ turnId: 'paced-chat', ...(line === undefined ? {} : { line }) })(() => Promise.resolve(ok(slots.state().taken)), (words) => { said.push(words); });
    return { slots, said, goal };
  };

  it('starts a goal of a line the user sent at once, past the plan’s pace that holds a task', async () => {
    const { slots, said, goal } = await pacedPlan();
    const task = slots.take('5', '/repo', 'build', () => ({ adapter: 'codex' }));
    expect(await goal('open the pricing page')).toEqual(ok(2));
    expect([said, slots.state().taken, slots.positionOf('5')]).toEqual([[], 1, 1]);
    slots.release('/other', '4');
    await task;
  });

  it.each([['no line', undefined], ['an empty line', '']])('holds a goal of a turn Briefy started itself, with %s, to the plan’s pace', async (_, line) => {
    const { slots, said, goal } = await pacedPlan();
    const result = goal(line);
    expect([said, slots.state().waiting]).toEqual([['queued · next for a slot · slowed: plan 90% used'], 1]);
    slots.release('/other', '4');
    expect(await result).toEqual(ok(1));
  });

  const heldOnFakeTime = (): ReturnType<typeof heldByMemory> => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    return heldByMemory();
  };

  it('takes nothing of a goal’s time for its wait: past the most a goal may take, it still starts', async () => {
    const h = await heldOnFakeTime();
    const result = h.start(() => Promise.resolve(ok(1)));
    await vi.advanceTimersByTimeAsync(GOAL.mostMs + 1);
    expect(h.slots.state().waiting).toBe(1);
    h.slots.release('/repo', '4');
    expect(await result).toEqual(ok(1));
  });

  it('gives the place up and runs nothing once the longest a goal may take from its call is over', async () => {
    const h = await heldOnFakeTime(), work = vi.fn(() => Promise.resolve(ok(1)));
    const result = h.start(work, Date.now() + GOAL.callMs);
    await vi.advanceTimersByTimeAsync(GOAL.callMs);
    expect(await result).toEqual(err(TOO_LATE));
    expect([h.slots.state().waiting, work.mock.calls.length, h.r.env.pool.acquire.mock.calls.length]).toEqual([0, 0, 0]);
  });

  it.each([
    ['a raw tool loop', { id: 'raw-openai' }, 'cannot receive screenshots'],
    ['a room-only CLI', { id: 'gemini', roomOnly: true }, 'cannot take a browser goal by itself'],
  ] as const)('never claims %s for a browser goal', async (_kind, capability, why) => {
    const r = browseRig({ capability });
    expect(browseRefusal(capability)).toContain(why);
    const run = chatBrowseOn({ repo: '/repo', store: r.store }, r.env)({ turnId: 'refused-chat' });
    expect(await run(() => Promise.resolve(ok('done')))).toEqual(err('no browse worker that can receive screenshots and drive continuations is available'));
    expect(r.env.pool.acquire).toHaveBeenCalledTimes(0);
  });
});
