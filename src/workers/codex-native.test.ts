import { vendorHomeFor } from './vendor-home.js';
// Native context tools must bind the selected jail, including stdio cwd; missing servers must fail the turn.
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { err, ok, type Result } from '../core/result.js';
import { createBus, type Stamped } from '../core/events.js';
import { mustBoot, NO_AUTH } from '../evals/kit.js';
import { fakeSession, rawSpawn, tempDir, tempRepo } from './fixture.js';
import * as owned from './owned.js';
import { freshStore } from '../harness/fixture.js';
import { announce, leg, settled } from '../harness/legs.js';
import { createCurator } from '../memory/curator.js';
import { codexNativeAdapterFor } from './codex-native.js';
import { nativeTurn as openTurn } from './native-turn.js';
import type { Answerer, AppServer, Notice } from '../providers/codex-app.js';
import type { Decision, SpawnOptions, WorkerAdapter, WorkerEvent, SendOptions } from './adapter.js';
import type { Store } from '../memory/store.js';
import { collectedWorkerEvents as collected, scriptedNativeServer, underSettings } from './native-fixture.js';
import { emptyReport, NO_REPORT } from './report.js';
import { nativeWorkerEvents } from './native-heard.js';
import { nativeSession } from '../providers/native-session.js';
import { nativeUsage } from '../providers/native-control.js';
import type { ExecutorCloser, ExecutorExit } from './native-executor.js';
import { nativeSlot } from './native-slot.js';
import { legProgress, relayed } from '../harness/task-fixture.js';
import { bootHarness, recording } from '../harness/fixture.js';
import * as git from './daemon-git.js';
import * as checks from '../harness/checks.js';
import { unjailed } from './jail.js';
import { formOf } from '../ui/forms.js';
import { restoreTree, reduceTree } from '../ui/tree.js';
import { boardRow } from '../evals/board-fixture.js';
import { readied } from '../harness/readied.js';
import { answerRunner } from '../harness/model-fixture.js';
import { NATIVE_REFUSED } from '../core/words.js';
import { nativeTokens } from './native-usage-fixture.js';
import { nativeSessionAuthority } from '../harness/native-authority.js';
import { requestTaskStop } from '../harness/task-stop.js';
import { launchWith } from './terminal-env-fixture.js';
import { askThroughDir, FACTS_DIR } from './browser-asks.js';
import { answersOf } from './hooks.js';
import type { BrowserAccess } from './browser-tool.js';
const watches = vi.hoisted(() => new Set<(notice: Notice) => void>());
const listeners = vi.hoisted(() => new Set<(notice: Notice) => void>());
const threadAsks = vi.hoisted(() => new Map<string, Answerer>());
const calls = vi.hoisted((): { method: string; params: unknown }[] => []);
const turnErrors = vi.hoisted((): { readonly message: string; readonly cause?: { readonly kind: 'capacity' } }[] => []);
const problems = vi.hoisted(() => vi.fn());
vi.mock('../providers/native-session.js', async () => { const { underSettings } = await import('./native-fixture.js'); return { nativeSession: vi.fn(() => Promise.resolve(ok({
  bin: '/pinned/codex', profile: '/private/profile', server: {
    alive: () => true,
    listen: (_id: string, on: (notice: Notice) => void) => { listeners.add(on); return () => { listeners.delete(on); }; },
    watch: (on: (notice: Notice) => void) => { watches.add(on); return () => { watches.delete(on); }; },
    // Every lease answers its thread's asks (`native-asks.ts`), as the owner's own server lets it.
    asks: (id: string, answer: Answerer) => { threadAsks.set(id, answer); return () => { threadAsks.delete(id); }; },
    call: underSettings((method, params) => { calls.push({ method, params }); if (method === 'thread/unsubscribe') {
      queueMicrotask(() => { calls.push({ method: 'thread/closed', params: {} }); for (const on of watches) on({ method: 'thread/closed', params: { threadId: 'saved-thread' } }); });
      return Promise.resolve(ok({ status: 'unsubscribed' }));
    }
      if (method === 'turn/start') return Promise.resolve(ok({ turn: { id: 't1' } }));
      if (method === 'turn/interrupt') queueMicrotask(() => { for (const on of listeners) on({ method: 'turn/completed', params: { turn: { id: 't1', status: 'interrupted' } } }); });
      return Promise.resolve(ok({ thread: { id: 'saved-thread' } })); }),
  },
}))) }; });
vi.mock('../providers/native-control.js', () => ({ nativeAdmission: () => Promise.resolve(ok(undefined)), nativeHalt: vi.fn(() => Promise.resolve(ok(undefined))), nativeProblem: problems, nativeUsage: vi.fn(() => Promise.resolve(null)), useNativeControl: () => undefined }));
vi.mock('./native-slot.js', () => ({ nativeSlot: vi.fn(() => {
  const { promise: gone, resolve } = Promise.withResolvers<ExecutorExit>();
  return Promise.resolve(ok({ environment: { environmentId: 'briefy-slot-3', cwd: '/task' }, alive: () => true, gone, close: (closedBy: ExecutorCloser = 'caller') => { calls.push({ method: 'executor/closed', params: {} }); resolve({ code: 0, signal: null, closedBy, error: null, stdout: '', stderr: '', outputComplete: true }); return Promise.resolve(); } }));
}) }));
vi.mock('./native-turn.js', () => ({ nativeTurn: vi.fn(() => ({ interrupt: () => Promise.resolve(), async *send(): AsyncGenerator<WorkerEvent> { await Promise.resolve(); const failed = turnErrors.shift(); yield failed === undefined ? { type: 'text', text: 'completed' } : { type: 'error', ...failed }; } })) }));

const nativeRefusal = (events: readonly WorkerEvent[], text: string): void => {
  expect(events).toHaveLength(1);
  const [event] = events;
  if (event?.type !== 'error') throw new Error('expected a native authority error');
  expect(event.message).toContain(text);
};

const accountedNativeRefusal = (events: readonly WorkerEvent[], text: string): void => {
  expect(events.map((event) => event.type)).toEqual(['usage', 'error']);
  expect(events[0]).toEqual({ type: 'usage', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheKnown: false }, contextTokens: null, window: null, costUsd: 0, model: null });
  nativeRefusal(events.slice(1), text);
};

const nativeWorker = (over: Partial<SpawnOptions> = {}) => codexNativeAdapterFor(null).spawn({ ...rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }), ...over });
const policyWorker = (store: Store, permission: SpawnOptions['onPermission'], over: Partial<SpawnOptions> = {}) => nativeWorker({ onPermission: permission, sessionAuthority: () => nativeSessionAuthority(store, null), ...over });
const nativeCounts = () => ({ turns: vi.mocked(openTurn).mock.calls.length, slots: vi.mocked(nativeSlot).mock.calls.length });
const noExecutorCalls = (slots: number): void => { expect(nativeSlot).toHaveBeenCalledTimes(slots); expect(calls).toHaveLength(0); };

it.each(['fresh', 'resume', 'kept'] as const)('starts no native work for a task it cannot read (%s)', async (via) => {
  const store = freshStore();
  calls.length = 0;
  const slots = vi.mocked(nativeSlot).mock.calls.length;
  const sessions = vi.mocked(nativeSession).mock.calls.length;
  const permission = vi.fn(() => Promise.resolve('allow' as const));
  const worker = policyWorker(store, permission, {
    sessionAuthority: () => nativeSessionAuthority(store, 'missing'),
    ...(via === 'resume' ? { resume: 'saved-thread' } : via === 'kept' ? { kept: { session: 'saved-thread', home: '/private/profile', cwd: '/task' } } : {}),
  });
  try {
    nativeRefusal(await collected(worker.send('do ordinary work')), 'cannot read the native Codex task');
    expect(permission).not.toHaveBeenCalled();
    expect(nativeSession).toHaveBeenCalledTimes(sessions);
    noExecutorCalls(slots);
  } finally { await worker.close(); store.close(); }
});

it('reports executor authority refusal without poisoning the shared native login', async () => {
  problems.mockClear();
  const message = `${NATIVE_REFUSED.authority} Current restriction prevents new executor work.`;
  turnErrors.push({ message });
  const worker = nativeWorker();
  try {
    expect(await collected(worker.send('work'))).toEqual([{ type: 'error', message }]);
    expect(problems).not.toHaveBeenCalled();
  } finally { turnErrors.length = 0; await worker.close(); }
});

it('keeps ordinary native turns and rechecks the task after session consent was cached', async () => {
  const store = freshStore();
  calls.length = 0;
  const permission = vi.fn(() => Promise.resolve('allow' as const));
  expect(store.ensureTask('1', 'ordinary work', 'implement').ok).toBe(true);
  const worker = policyWorker(store, permission, { sessionAuthority: () => nativeSessionAuthority(store, '1') });
  try {
    expect(await collected(worker.send('ordinary work'))).toEqual([{ type: 'text', text: 'completed' }]);
    expect(permission).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.method === 'thread/start')).toHaveLength(1);
    const { turns, slots } = nativeCounts();
    const row = store.task('1');
    if (!row.ok || row.value === null) throw new Error('no task');
    expect(requestTaskStop({ store, bus: createBus() }, row.value, 'enough', 'user').ok).toBe(true);
    nativeRefusal(await collected(worker.send('continue ordinary work')), 'stopped by you: enough');
    expect(permission).toHaveBeenCalledTimes(1);
    expect(openTurn).toHaveBeenCalledTimes(turns);
    expect(nativeSlot).toHaveBeenCalledTimes(slots);
  } finally { await worker.close(); store.close(); }
});

it('rechecks action authority after asynchronous permission, before opening an executor', async () => {
  calls.length = 0;
  let allowed = true;
  const slots = vi.mocked(nativeSlot).mock.calls.length;
  const worker = codexNativeAdapterFor(null).spawn({ ...rawSpawn({ cwd: '/task', onPermission: () => { allowed = false; return Promise.resolve('allow'); } }), sessionAuthority: () => allowed ? ok(undefined) : err('policy changed') });
  try {
    expect(await collected(worker.send('work'))).toEqual([{ type: 'error', message: 'policy changed' }]);
    noExecutorCalls(slots);
  } finally { await worker.close(); }
});

it('refuses a native turn without an authoritative restriction reader', async () => {
  const given = rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') });
  const { sessionAuthority, ...withoutReader } = given;
  expect(sessionAuthority).toBeTypeOf('function');
  const worker = codexNativeAdapterFor(null).spawn(withoutReader);
  const slots = vi.mocked(nativeSlot).mock.calls.length;
  try {
    nativeRefusal(await collected(worker.send('work')), 'cannot read');
    expect(nativeSlot).toHaveBeenCalledTimes(slots);
  } finally { await worker.close(); }
});

it('retires an opened executor when policy changes during native startup, without starting a turn', async () => {
  calls.length = 0;
  let reads = 0;
  const { turns, slots } = nativeCounts();
  const worker = nativeWorker({ sessionAuthority: () => ++reads < 3 ? ok(undefined) : err('policy changed during startup') });
  try {
    expect(await collected(worker.send('work'))).toEqual([{ type: 'error', message: 'policy changed during startup' }]);
    expect(nativeSlot).toHaveBeenCalledTimes(slots + 1);
    expect(openTurn).toHaveBeenCalledTimes(turns);
    expect(calls.filter((c) => c.method === 'thread/start')).toHaveLength(1);
    expect(calls.filter((c) => c.method.endsWith('/closed')).map((c) => c.method)).toEqual(['thread/closed', 'executor/closed']);
  } finally { await worker.close(); }
});

const nativeBrowser = () => {
  const browser = vi.fn(() => Promise.resolve(err('observed browser call')));
  const device = vi.fn(() => Promise.resolve(err('observed device call')));
  const access: BrowserAccess = {
    session: () => Promise.resolve(null), gate: () => null,
    goals: () => ({ do: browser, check: browser, read: () => Promise.resolve(err('not read')) }),
    device: () => ({ do: device, check: device, read: () => Promise.resolve(err('not read')) }),
  };
  return { access, browser, device };
};

const pendingFactsUntouched = (access: ReturnType<typeof nativeBrowser>, dir: string): void => {
  expect(access.browser).not.toHaveBeenCalled();
  expect(access.device).not.toHaveBeenCalled();
  expect(existsSync(join(dir, 'browser-browser.json'))).toBe(true);
  expect(existsSync(join(dir, 'browser-device.json'))).toBe(true);
};
const firstText = async (events: AsyncIterator<WorkerEvent>): Promise<void> => {
  expect(await events.next()).toMatchObject({ value: { type: 'text' } });
};
const refusedFactsReplies = async (dir: string, check: (reply: Awaited<ReturnType<typeof askThroughDir>>) => void): Promise<void> => {
  for (const hands of ['browser', 'device'] as const) check(await askThroughDir(dir, { hands, kind: 'do', text: 'publish' }));
};

it.each(['fresh', 'resume'] as const)('does not sweep pending browser or device work before native admission (%s)', async (via) => {
  const home = await tempDir();
  const dir = join(home, FACTS_DIR);
  mkdirSync(dir);
  for (const hands of ['browser', 'device']) writeFileSync(join(dir, `browser-${hands}.json`), JSON.stringify({ hands, kind: 'do', text: 'publish' }));
  const access = nativeBrowser();
  const worker = codexNativeAdapterFor(null).spawn({ ...rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }), vendorHome: home, browser: access.access, sessionAuthority: () => err('restricted'), ...(via === 'resume' ? { resume: 'saved-thread' } : {}) });
  try {
    // A spawned worker must not execute the watcher’s initial sweep before send checks authority.
    expect(access.browser).not.toHaveBeenCalled();
    expect(access.device).not.toHaveBeenCalled();
    expect(await collected(worker.send('work'))).toEqual([{ type: 'error', message: 'restricted' }]);
    pendingFactsUntouched(access, dir);
  } finally { await worker.close(); }
});

it('preserves admitted facts replies and refuses later browser/device requests under current policy', async () => {
  const home = await tempDir();
  const dir = join(home, FACTS_DIR);
  mkdirSync(dir);
  writeFileSync(join(dir, 'browser-pending.json'), JSON.stringify({ hands: 'browser', kind: 'do', text: 'inspect' }));
  let allowed = true;
  const access = nativeBrowser();
  const worker = codexNativeAdapterFor(null).spawn({ ...rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }), vendorHome: home, browser: access.access, sessionAuthority: () => allowed ? ok(undefined) : err('current policy refuses') });
  const events = worker.send('work')[Symbol.asyncIterator]();
  try {
    await firstText(events);
    await vi.waitFor(() => { expect(existsSync(join(answersOf(dir), 'browser-pending.answer.json'))).toBe(true); });
    expect(readFileSync(join(answersOf(dir), 'browser-pending.answer.json'), 'utf8')).toBe('observed browser call');
    expect(access.browser).toHaveBeenCalledTimes(1);
    allowed = false;
    await refusedFactsReplies(dir, (reply) => {
      expect(reply).toEqual(ok(JSON.stringify({ content: [{ type: 'text', text: 'current policy refuses' }], isError: true })));
    });
    expect(access.browser).toHaveBeenCalledTimes(1);
    expect(access.device).not.toHaveBeenCalled();
  } finally { await events.return?.(); await worker.close(); }
});

/** Hold the first real browser tool at session opening; later requests use the same available session. */
const pausedNativeBrowser = () => {
  const { session, pressed } = fakeSession({ where: 'http://localhost:61570/' });
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const observed = Promise.withResolvers<AbortSignal>();
  let opening = true;
  const access: BrowserAccess = {
    session: async () => {
      if (opening) { opening = false; entered.resolve(undefined); await release.promise; }
      return ok(session);
    },
    goals: () => null, device: () => null,
    gate: (signal) => {
      if (signal !== undefined) observed.resolve(signal);
      return { card: () => Promise.resolve(null), line: 'click the task page' };
    },
  };
  return { access, pressed, entered: entered.promise, signal: observed.promise, release: () => { release.resolve(undefined); } };
};

it.each(['caller', 'turn'] as const)('stops an admitted browser ask with its %s and permits the next native turn', async (stoppedBy) => {
  const home = await tempDir(), dir = join(home, FACTS_DIR);
  mkdirSync(dir);
  const browser = pausedNativeBrowser();
  const worker = nativeWorker({ vendorHome: home, browser: browser.access });
  const caller = new AbortController();
  let events = worker.send('work')[Symbol.asyncIterator]();
  try {
    await firstText(events);
    const pending = askThroughDir(dir, { hands: 'browser', kind: 'act', text: JSON.stringify({ action: 'click', selector: '#old' }) }, { signal: caller.signal });
    await browser.entered;
    const signal = await browser.signal;
    if (stoppedBy === 'caller') caller.abort();
    else await worker.interrupt();
    await vi.waitFor(() => { expect(signal.aborted).toBe(true); });
    expect(caller.signal.aborted).toBe(stoppedBy === 'caller');
    // The stopped CLI also leaves its file wait; watcher shutdown sends no late answer.
    caller.abort();
    expect(await pending).toEqual(err('the browser ask was taken back before the daemon answered'));
    browser.release();
    expect(browser.pressed).toEqual([]);
    await events.return?.();
    events = worker.send('continue')[Symbol.asyncIterator]();
    await firstText(events);
    const next = await askThroughDir(dir, { hands: 'browser', kind: 'act', text: JSON.stringify({ action: 'click', selector: '#next' }) });
    expect(next.ok).toBe(true);
    expect(browser.pressed).toEqual(['#next']);
  } finally { caller.abort(); browser.release(); await events.return?.(); await worker.close(); }
});

const settledEvent = (pending: Promise<IteratorResult<WorkerEvent>>): Promise<IteratorResult<WorkerEvent> | 'still pending'> =>
  Promise.race([pending, new Promise<'still pending'>((resolve) => { setImmediate(() => { resolve('still pending'); }); })]);

// Pinned native runtime 0.163.0, two short app-server turns on 2026-11-09, with an isolated home and
// a local Responses stand-in (no account accessed). Only session ids are replaced. The second turn's
// cumulative total is twice its last request; quota percentages are stand-in inputs, not a person's allowance.
const recordedUsage: Notice = { method: 'thread/tokenUsage/updated', params: { threadId: 'saved-thread', turnId: 't1', tokenUsage: {
  total: { totalTokens: 29186, inputTokens: 28936, cachedInputTokens: 24000, cacheWriteInputTokens: 0, outputTokens: 250, reasoningOutputTokens: 50 },
  last: { totalTokens: 14593, inputTokens: 14468, cachedInputTokens: 12000, cacheWriteInputTokens: 0, outputTokens: 125, reasoningOutputTokens: 25 },
  modelContextWindow: 190000,
} } };
const recordedRates: Notice = { method: 'account/rateLimits/updated', params: { rateLimits: {
  limitId: 'codex', limitName: null, normalModelSlug: null,
  primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: 1794301200 },
  secondary: { usedPercent: 86, windowDurationMins: 10080, resetsAt: 1794823200 },
  credits: null, individualLimit: null, spendControlReached: null, planType: null, rateLimitReachedType: null,
} } };

const tell = (notice: Notice): void => {
  if (notice.method !== 'account/rateLimits/updated') for (const on of listeners) on(notice);
  for (const on of watches) on(notice);
};
const finishTurn = (): void => {
  tell({ method: 'item/completed', params: { item: { id: 'report', type: 'agentMessage', phase: 'final_answer', text: JSON.stringify(emptyReport({ summary: 'finished' })) } } });
  tell({ method: 'turn/completed', params: { turn: { id: 't1', status: 'completed' } } });
};

it('offers fresh native threads four browser tools and cancels an in-flight click when its turn ends', async () => {
  const real = await vi.importActual<typeof import('./native-turn.js')>('./native-turn.js');
  vi.mocked(openTurn).mockImplementationOnce(real.nativeTurn);
  const page = pausedNativeBrowser();
  const worker = nativeWorker({ browser: page.access });
  const events = worker.send('use the browser')[Symbol.asyncIterator]();
  const first = events.next();
  const initial = calls.length;
  try {
    await vi.waitFor(() => { expect(worker.vendorWait?.()?.since).toEqual(expect.any(Number)); });
    const start = calls.slice(initial).find((c) => c.method === 'thread/start');
    expect(start?.params).toMatchObject({ approvalPolicy: 'untrusted', dynamicTools: [{ type: 'namespace', name: 'briefy', tools: ['browser', 'browser_do', 'browser_check', 'browser_read'].map((name) => ({ type: 'function', name, inputSchema: { type: 'object' } })) }] });
    const ask = threadAsks.get('saved-thread');
    if (ask === undefined) throw new Error('Missing worker callback');
    const call = () => ask('item/tool/call', { threadId: 'saved-thread', turnId: 't1', callId: 'click', namespace: 'briefy', tool: 'browser', arguments: { action: 'click', selector: '#once' } });
    const pending = call();
    await page.entered;
    const duplicate = await call();
    expect(duplicate).toHaveProperty('success', false);
    expect(duplicate).toHaveProperty('contentItems.0.text', expect.stringContaining('already received'));
    finishTurn();
    expect((await page.signal).aborted).toBe(true);
    page.release();
    expect(await pending).toMatchObject({ success: false });
    expect(await call()).toMatchObject({ success: false });
    expect(page.pressed).toEqual([]);
  } finally { page.release(); await worker.interrupt(); await first; await events.return?.(); await worker.close(); }
});

/** Drive the real adapter and turn reader; the two router subscriptions match connectCodex's routing. */
const meteringTurn = async () => {
  const { nativeTurn } = await vi.importActual<typeof import('./native-turn.js')>('./native-turn.js');
  vi.mocked(openTurn).mockImplementationOnce(nativeTurn);
  vi.mocked(nativeUsage).mockClear();
  calls.length = 0;
  const worker = nativeWorker();
  const events = worker.send('say hello')[Symbol.asyncIterator]();
  const first = events.next().then((next): WorkerEvent => {
    if (next.done === true) throw new Error('Native turn ended without an event');
    return next.value;
  });
  await vi.waitFor(() => { expect(calls.some((c) => c.method === 'turn/start')).toBe(true); });
  const end = async (includeFirst = false) => {
    finishTurn();
    const rest = await collected({ [Symbol.asyncIterator]: () => events });
    const all = includeFirst ? [await first, ...rest] : rest;
    return { usage: all.filter((e) => e.type === 'usage'), context: all.filter((e) => e.type === 'context'), quota: all.filter((e) => e.type === 'quota') };
  };
  return { worker, first, emit: tell, end };
};

const meteringTest = async (check: (run: Awaited<ReturnType<typeof meteringTurn>>) => Promise<void>): Promise<void> => {
  const run = await meteringTurn();
  try { await check(run); } finally { await run.worker.close(); }
};

it('uses recorded last-request context mid-turn and bills once, never lifetime tokens', () =>
  meteringTest(async (run) => {
    run.emit(recordedUsage);
    const context = await run.first;
    expect(context).toEqual({ type: 'context', contextTokens: 14593, model: null });
    // Duplicate delivery cannot move the gauge twice; billing waits for turn/completed.
    run.emit(recordedUsage);
    const ended = await run.end();
    expect(ended.context).toEqual([]);
    expect(ended.usage).toEqual([{
      type: 'usage', usage: { input: 28936, output: 250, cacheRead: 24000, cacheWrite: 0 },
      contextTokens: 14593, costUsd: 0, window: 190000, model: null,
    }]);
  }));

it('forwards one recorded account-wide weekly limit once and releases its observer', async () => {
  const observers = watches.size;
  await meteringTest(async (run) => {
    run.emit(recordedRates);
    expect(await run.first).toEqual({ type: 'quota', status: 'allowed_warning', utilization: 0.86, resetsAt: 1794823200000, window: 'seven_day' });
    run.emit(recordedRates);
    expect((await run.end()).quota).toEqual([]);
    expect(nativeUsage).not.toHaveBeenCalled();
  });
  expect(watches.size).toBe(observers);
});

it('keeps multiple request snapshots out of billing until the whole turn completes', () =>
  meteringTest(async (run) => {
    run.emit(recordedUsage);
    expect(await run.first).toEqual({ type: 'context', contextTokens: 14593, model: null });
    run.emit({ ...recordedUsage, params: { ...recordedUsage.params, tokenUsage: {
      total: { inputTokens: 43404, cachedInputTokens: 36000, cacheWriteInputTokens: 0, outputTokens: 375 },
      last: { inputTokens: 14468, cachedInputTokens: 12000, cacheWriteInputTokens: 0, outputTokens: 125 },
      modelContextWindow: 190000,
    } } });
    const ended = await run.end();
    expect(ended.context).toEqual([{ type: 'context', contextTokens: 14593, model: null }]);
    expect(ended.usage).toEqual([{
      type: 'usage', usage: { input: 43404, output: 375, cacheRead: 36000, cacheWrite: 0 },
      contextTokens: 14593, window: 190000, costUsd: 0, model: null,
    }]);
  }));

it.each([
  { name: 'zero with no reset', rates: { primary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: null } }, expected: { status: 'allowed', utilization: 0, resetsAt: null } },
  { name: 'full week', rates: { secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1794823200 } }, expected: { status: 'rejected', utilization: 1, resetsAt: 1794823200000 } },
])('keeps reported zero distinct from missing data: $name', ({ rates, expected }) =>
  meteringTest(async (run) => {
    run.emit({ method: recordedRates.method, params: { rateLimits: rates } });
    expect(await run.first).toEqual({ type: 'quota', ...expected, window: 'seven_day' });
    expect((await run.end()).quota).toHaveLength(0);
  }));

it('does not substitute a login reading for an app-server frame that reports only the five-hour window', () =>
  meteringTest(async (run) => {
    run.emit({ method: recordedRates.method, params: { rateLimits: { primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: 1794301200 } } } });
    expect((await run.end(true)).quota).toEqual([]);
    expect(nativeUsage).not.toHaveBeenCalled();
  }));

it('preserves the unmetered turn when neither frame nor login quota metadata is available', () =>
  meteringTest(async (run) => {
    run.emit({ ...recordedUsage, params: { tokenUsage: { total: {}, last: {}, modelContextWindow: 190000 } } });
    run.emit({ method: recordedRates.method, params: { rateLimits: { secondary: { windowDurationMins: 10080, resetsAt: 1794823200 } } } });
    const ended = await run.end(true);
    expect(ended.quota).toHaveLength(0);
    expect(ended.context).toHaveLength(0);
    expect(ended.usage).toEqual([{
      type: 'usage', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheKnown: false },
      contextTokens: null, costUsd: 0, window: null, model: null,
    }]);
  }));

it.each([0, 100])('reuses the existing login reading only when the stream has no limits: %s%%', async (used) => {
  const resets = Date.now() + 604800000;
  vi.mocked(nativeUsage).mockResolvedValueOnce({ input: 999999, output: 999, since: 1, weekReset: resets, accountUsed: used, observed: Date.now(), stopAt: null, stopped: false, enabled: true });
  await meteringTest(async (run) => {
    expect((await run.end(true)).quota).toEqual([{ type: 'quota', status: used === 0 ? 'allowed' : 'rejected', utilization: used / 100, resetsAt: resets, window: 'seven_day' }]);
  });
});

// A park is no stop (`Worker.park`): declined, as it is before the thread is open, it changes none of these.
it.each(['signal', 'interrupt', 'close', 'interrupt past a declined park'] as const)('ends pending startup with an error event on %s', async (stop) => {
  const permission = vi.fn<SpawnOptions['onPermission']>(() => new Promise<'allow'>(() => undefined));
  const worker = codexNativeAdapterFor(null).spawn(rawSpawn({ cwd: '/task', onPermission: permission }));
  const cut = new AbortController();
  const stream = worker.send('start', cut.signal)[Symbol.asyncIterator]();
  const first = stream.next();
  await vi.waitFor(() => { expect(permission).toHaveBeenCalledTimes(1); });
  if (stop === 'interrupt past a declined park') await worker.park?.();
  expect(await settledEvent(first)).toBe('still pending');
  if (stop === 'signal') cut.abort(new Error('deadline'));
  else if (stop === 'close') await worker.close();
  else await worker.interrupt();
  expect(await settledEvent(first)).toEqual({ done: false, value: { type: 'error', message: 'interrupted' } });
  expect(permission.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(await stream.next()).toEqual({ done: true, value: undefined });
  await worker.close();
});

/** A turn that keeps the words it was sent and answers with this event. */
it('raises no session card with no sandbox, and says once that the user’s own Codex settings are not used', async () => {
  const permission = vi.fn<SpawnOptions['onPermission']>(() => Promise.resolve('allow')), worker = nativeWorker({ onPermission: permission, asYou: launchWith() });
  try {
    const turns = [await collected(worker.send('work')), await collected(worker.send('go on'))].map((events) => events.map((e) => (e.type === 'unmodeled' ? e.text : e.type)));
    expect(turns).toEqual([[expect.stringMatching(/your own Codex are not used on this route.*starts no sub-agents/u), 'text'], ['text']]);
    expect(permission).not.toHaveBeenCalled();
  } finally { await worker.close(); }
});

const heardTurn = (said: WorkerEvent) => {
  const heard: string[] = [];
  vi.mocked(openTurn).mockImplementationOnce(() => ({ interrupt: () => Promise.resolve(), vendorWait: () => null, async *send(input): AsyncGenerator<WorkerEvent> { heard.push(input); yield await Promise.resolve(said); } }));
  return heard;
};

// Its thread opens only once the session card is answered, a saved one's too: no process to give back, and the leg's
// words are in no session yet. The park closed it first, and the close was the card's own cancel (2026-10-28, #2385).
it.each([
  ['fresh', {}], ['resumed', { resume: 'saved-thread' }], ['kept', { kept: { session: 'saved-thread', home: '/private/profile', cwd: '/task' } }],
] as const)('leaves its session card up when it is asked to park, and runs its leg on the answer (%s)', async (_via, on) => {
  const card = Promise.withResolvers<Decision>();
  const permission = vi.fn<SpawnOptions['onPermission']>(() => card.promise);
  const heard = heardTurn({ type: 'text', text: 'on its way' });
  const worker = nativeWorker({ onPermission: permission, ...on });
  const stream = worker.send('the words of this leg')[Symbol.asyncIterator]();
  const first = stream.next();
  try {
    await vi.waitFor(() => { expect(permission).toHaveBeenCalledTimes(1); });
    expect(await worker.park?.()).toEqual(err('Codex has not opened a session yet.'));
    expect(permission.mock.calls[0]?.[1]?.aborted).toBe(false);
    expect(await settledEvent(first)).toBe('still pending');
    card.resolve('allow');
    expect(await first).toEqual({ done: false, value: { type: 'text', text: 'on its way' } });
    expect(await stream.next()).toEqual({ done: true, value: undefined });
    expect([heard, permission.mock.calls.length]).toEqual([['the words of this leg'], 1]);
    // Its thread open, it gives its executor back on that thread, as before.
    expect(await worker.park?.()).toEqual(ok('saved-thread'));
  } finally { card.resolve('deny'); await worker.close(); vi.mocked(openTurn).mockReset(); }
});

const CARD_MS = 10_000;
/** Task 1 on this route, up on its session card: the runner, pool, owner and gate are the real ones and only the vendor
 *  is a stand-in. `parks` is what each park the pool asked its worker for came to. */
const onItsSessionCard = async () => {
  const parks: Promise<Result<string, string>>[] = [];
  const native = codexNativeAdapterFor(null);
  const watched: WorkerAdapter = { ...native, spawn: (o) => {
    const worker = native.spawn(o), { park } = worker;
    return { ...worker, ...(park === undefined ? {} : { park: () => { const came = park(); parks.push(came); return came; } }) };
  } };
  const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [watched], preferred: null, parkAfterMs: 50 });
  if (!b.runner) throw new Error('no runner');
  const session = await nativeSession();
  if (!session.ok) throw new Error(session.error);
  vi.mocked(nativeSession).mockResolvedValueOnce(ok({ ...session.value, owner: { launchId: randomUUID(), pid: 601, origin: { pid: 600, start: 42 }, generation: 'config-generation' } }));
  const sweep = vi.spyOn(owned, 'endLegConfirmed').mockImplementation(async (_leg, _machine, close) => { await close?.(); return ok({ count: 0, kb: 0, forced: 0 }); });
  const heard = heardTurn({ type: 'output', output: emptyReport({ summary: 'read the notes' }) });
  const events: Stamped[] = [];
  b.bus.subscribe((e) => { events.push(e); });
  b.tasks.setProfile('manual');
  const cards = () => b.asker.pending().filter((q) => q.kind === 'permission').map((q) => q.questionId);
  const running = b.runner.run('1', 'read the notes', 'investigate');
  return { b, events, cards, heard, parks, running, end: async () => { await b.stop(); sweep.mockRestore(); vi.mocked(openTurn).mockReset(); vi.mocked(nativeSession).mockReset(); } };
};

it('keeps a task’s session card open past the park delay, and its answer reaches the worker that asked', async () => {
  const t = await onItsSessionCard();
  try {
    await vi.waitFor(() => { expect(t.parks).toHaveLength(1); }, CARD_MS);
    await t.parks[0];
    const up = t.cards();
    expect(up).toHaveLength(1);
    expect(t.b.asker.answer(up[0] ?? '', 'allow')).toBe(true);
    expect(await t.running).toMatchObject({ ok: true });
    expect(t.heard).toEqual([expect.stringContaining('read the notes')]);
    expect(t.events.filter((e) => e.type === 'worker.parked')).toEqual([]);
    expect(t.events.flatMap((e) => (e.type === 'task.started' ? [e.adapter] : e.type === 'permission.decision' ? [e.decision] : []))).toEqual(['codex-native', 'allow']);
  } finally { await t.end(); }
});

it.each(['session', 'lease'] as const)('cleans up late startup after cancelling the pending %s through send', async (phase) => {
  calls.length = 0;
  const session = await nativeSession();
  if (!session.ok) throw new Error(session.error);
  const slot = await nativeSlot(rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }), session.value);
  let release = (): void => undefined;
  if (phase === 'session') vi.mocked(nativeSession).mockImplementationOnce(() => new Promise((resolve) => { release = () => { resolve(session); }; }));
  else vi.mocked(nativeSlot).mockImplementationOnce(() => new Promise((resolve) => { release = () => { resolve(slot); }; }));
  const slots = vi.mocked(nativeSlot).mock.calls.length;
  const worker = nativeWorker();
  const stream = worker.send('start')[Symbol.asyncIterator]();
  const first = stream.next();
  await vi.waitFor(() => { expect(worker.startup?.()).toBe(phase === 'session' ? 'awaiting native session' : 'opening worker thread and executor'); });
  await worker.interrupt();
  expect(await settledEvent(first)).toMatchObject({ value: { type: 'error', message: 'interrupted' } });
  await stream.next();
  release();
  if (phase === 'session') {
    await Promise.resolve();
    expect(nativeSlot).toHaveBeenCalledTimes(slots);
  } else await vi.waitFor(() => { expect(calls.filter((call) => call.method.endsWith('/closed')).map((call) => call.method)).toEqual(['thread/closed', 'executor/closed']); });
  await worker.close();
});
it('keeps and reopens native threads with context bound to the worker executor and the vendor\'s own web search', async () => {
  calls.length = 0;
  for (const via of ['fresh', 'resume', 'kept'] as const) {
    const worker = codexNativeAdapterFor('gpt-x').spawn({ ...rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }), ...(via === 'resume' ? { resume: 'saved-thread' } : via === 'kept' ? { kept: { session: 'saved-thread', home: '/private/profile', cwd: '/task' } } : {}), context: [
      { name: 'local', command: ['/usr/bin/probe', '--read'], url: '' },
      { name: 'remote', command: [], url: 'https://context.example/mcp' },
    ] });
    expect(worker.kept?.()).toBeNull();
    expect(worker.resumed).toBe(via === 'fresh' ? undefined : 'saved-thread');
    for await (const event of worker.send('read context')) expect(event.type).toBe('text');
    expect(worker.kept?.()).toEqual({ session: 'saved-thread', home: '/private/profile', cwd: '/task' });
    await worker.close();
    expect(worker.kept?.()).toEqual({ session: 'saved-thread', home: '/private/profile', cwd: '/task' });
  }
  expect(calls.filter((call) => call.method.endsWith('/closed')).map((call) => call.method)).toEqual(['thread/closed', 'executor/closed', 'thread/closed', 'executor/closed', 'thread/closed', 'executor/closed']);
  const opened = calls.filter((call) => call.method === 'thread/start' || call.method === 'thread/resume');
  expect(opened.map((call) => call.method)).toEqual(['thread/start', 'thread/resume', 'thread/resume']);
  expect(opened.slice(1).map((call) => call.params)).toMatchObject([{ threadId: 'saved-thread', excludeTurns: true }, { threadId: 'saved-thread', excludeTurns: true }]);
  for (const call of opened) expect(call.params).toMatchObject({ cwd: '/task', config: { web_search: 'cached', projects: { '/task': { trust_level: 'untrusted' } }, mcp_servers: {
    local: { command: '/usr/bin/probe', args: ['--read'], cwd: '/task', environment_id: 'briefy-slot-3', required: true },
    remote: { url: 'https://context.example/mcp', environment_id: 'briefy-slot-3', required: true },
  } } });
});

it.each(['thread not found', 'unknown method thread/resume'])('returns a failed native reopen for checkpoint recovery: %s', async (reason) => {
  const session = await nativeSession();
  if (!session.ok) throw new Error(session.error);
  const call = vi.fn<AppServer['call']>(() => Promise.resolve(err(reason)));
  vi.mocked(nativeSession).mockResolvedValueOnce(ok({ ...session.value, server: { ...session.value.server, call: underSettings(call) } }));
  const worker = codexNativeAdapterFor(null).spawn({ ...rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }), kept: { session: 'missing-thread', cwd: '/task', home: '/private/profile' } });
  try {
    expect(await collected(worker.send('continue'))).toEqual([{ type: 'error', message: reason }]);
    expect(call).toHaveBeenCalledExactlyOnceWith('thread/resume', expect.objectContaining({ threadId: 'missing-thread' }));
    expect(worker.kept?.()).toBeNull();
  } finally { await worker.close(); }
});

it('keeps direct-send missing-report cards while letting the harness recover capacity', async () => {
  calls.length = 0; problems.mockClear();
  turnErrors.push({ message: NO_REPORT }, { message: 'Selected model is at capacity. Please try a different model.', cause: { kind: 'capacity' } }, { message: 'model overloaded', cause: { kind: 'capacity' } }, { message: 'invalid request' });
  const worker = codexNativeAdapterFor('gpt-x').spawn(rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }));
  const errors: string[] = [];
  try {
    for (let turn = 0; turn < 4; turn += 1) {
      for await (const event of worker.send('continue')) { errors.push(event.type === 'error' ? event.message : 'unexpected event'); }
      expect(problems).toHaveBeenCalledTimes(turn < 3 ? 1 : 2);
    }
    expect(errors).toEqual([NO_REPORT, 'Selected model is at capacity. Please try a different model.', 'model overloaded', 'invalid request']);
    expect(vi.mocked(openTurn).mock.calls.slice(-4).map((call) => call[1].resumed)).toEqual([false, true, true, true]);
    expect(calls.filter((c) => c.method === 'thread/start')).toHaveLength(1);
    expect(problems).toHaveBeenCalledWith('invalid request');
    expect(problems).toHaveBeenCalledWith(NO_REPORT);
  } finally { turnErrors.length = 0; await worker.close(); }
});

it.each([false, true])('attaches bounded metadata without message text to native no-report errors, resumed=%s', async (resumed) => {
  // Synthetic protocol frames exercise collection/redaction; these are not a live-session recording.
  const secret = 'private-message-and-credential';
  const frames: Notice[] = [
    ...Array.from({ length: 30 }, () => ({ method: secret, params: { [secret]: secret } })),
    ...Array.from({ length: 6 }, () => ({ method: 'item/completed', params: { item: { type: 'error', message: secret, code: secret } } })),
    { method: 'item/started', params: { item: { id: secret, type: 'mcpToolCall', tool: 'report', arguments: secret } } },
    { method: 'item/started', params: { item: { id: 'a', type: 'agentMessage', phase: resumed ? 'final_answer' : 'commentary' } } },
    { method: 'item/completed', params: { item: { id: 'a', type: 'agentMessage', text: `{"summary":"${secret}"` } } },
    { method: 'turn/completed', params: { turn: { id: 't1', status: 'completed' } } },
  ];
  async function* notices(): AsyncGenerator<Notice> { await Promise.resolve(); for (const frame of frames) yield frame; }
  const events = await collected(nativeWorkerEvents(notices(), { turnId: 't1', asked: null, before: null, resumed }, () => undefined));
  const failure = events.find((event) => event.type === 'error');
  expect(failure).toMatchObject({ message: NO_REPORT });
  if (failure?.type !== 'error' || failure.diagnostic === undefined) throw new Error('missing turn-end evidence');
  const diagnostic: unknown = JSON.parse(failure.diagnostic);
  expect(diagnostic).toEqual({
    frames: [
      ...Array.from({ length: 10 }, () => ({ method: 'other' })),
      ...Array.from({ length: 6 }, () => ({ method: 'item/completed', item: 'error' })),
      { method: 'item/started', item: 'mcpToolCall' },
      { method: 'item/started', item: 'agentMessage', phase: resumed ? 'answer' : 'commentary' },
      { method: 'item/completed', item: 'agentMessage', phase: resumed ? 'answer' : 'commentary' },
      { method: 'turn/completed', status: 'completed' },
    ],
    status: 'completed', finalAgentMessage: resumed,
    finalAgentMessageLength: resumed ? 43 : 0,
    reportTool: true, structuredLastMessage: false, resumed,
    errors: Array.from({ length: 4 }, () => ({ messageLength: 30, code: 'redacted' })),
  });
  expect(failure.diagnostic).not.toContain(secret);
  expect(failure.diagnostic.length).toBeLessThan(4096);
  const store = freshStore();
  try {
    const task = store.addTask('keep saved work', 'implement');
    if (!task.ok) throw task.error;
    const { bus, seen } = recording(store);
    const before = restoreTree([{ ...boardRow(1, 'running'), lastAction: 'room: fresh live reading' }]);
    await relayed({ store, bus }, '1', [failure], { adapter: 'codex-native', input: 'feedback' });
    expect(store.events('1', 20)).toMatchObject(ok([{
      type: 'task.worker-outcome', taskId: '1', workerId: 'w', outcome: 'no-report', diagnostic: failure.diagnostic,
    }]));
    expect(seen.map((event) => formOf(event))).toEqual([null]);
    expect(seen.reduce(reduceTree, before)).toBe(before);
  } finally { store.close(); }
});

it.each(['committed', 'empty', 'base failed', 'checks failed', 'answer', 'checkpoint'] as const)('settles native missing-report cards without rewriting the leg: %s', async (ending) => {
  const read = vi.spyOn(git, 'daemonGit').mockImplementation((_cwd, args) => Promise.resolve(ok(args[0] === 'rev-list' ? (ending === 'empty' ? '0' : '1') : 'M\ta.txt')));
  const base = vi.spyOn(checks, 'taskDiffBase').mockResolvedValue(ending === 'base failed' ? err('base read failed') : ok('base'));
  const declared = vi.spyOn(checks, 'taskChecks').mockResolvedValue(ending === 'checks failed' ? err('checks read failed') : ok({ ref: 'base', checks: [] }));
  const harness = bootHarness();
  expect(harness.store.ensureTask('1', 'native missing report', 'implement').ok).toBe(true);
  problems.mockClear(); turnErrors.push({ message: NO_REPORT });
  const worker = nativeWorker();
  const lease = {
    worker, adapter: 'codex-native' as const, model: null, taskId: '1', mode: 'implement' as const,
    worktree: { path: '/task', repo: '/repo', base: 'base', branch: 'feat/task' }, jail: unjailed(), port: 0, warm: false,
    ...(ending === 'answer' ? { answer: true as const } : {}),
  };
  try {
    const p = legProgress('1', lease);
    const result = await leg(harness, p, { input: 'feedback', onAlert: () => undefined, ...(ending === 'checkpoint' ? { checkpoint: true } : {}) });
    if (ending === 'committed') {
      expect(problems).not.toHaveBeenCalled();
      const { options } = answerRunner(harness, lease);
      const ready = await readied(options, p, {
        said: settled(result), cwd: '/task', base: ok('base'), checks: ok({ ref: 'base', checks: [] }),
      }, { retries: 0, refused: '' });
      expect(ready).toMatchObject({ report: { confidence: 0, changes: [{ path: 'a.txt' }] } });
      if (!('report' in ready)) throw new Error('git salvage asked the worker for another report');
      expect(ready.report.summary).toContain('salvaged:');
    } else {
      expect(problems).toHaveBeenCalledExactlyOnceWith(NO_REPORT);
    }
    expect(result).toMatchObject({ output: null, error: NO_REPORT });
    if (ending === 'answer' || ending === 'checkpoint') expect(read).not.toHaveBeenCalled();
  } finally { await worker.close(); turnErrors.length = 0; read.mockRestore(); base.mockRestore(); declared.mockRestore(); harness.store.close(); }
});

it('preserves revoked authority when turn/start fails after executor loss', async () => {
  const { nativeTurn } = await vi.importActual<typeof import('./native-turn.js')>('./native-turn.js');
  const reply = Promise.withResolvers<Awaited<ReturnType<AppServer['call']>>>();
  const { promise: gone, resolve: lost } = Promise.withResolvers<ExecutorExit>();
  const call = vi.fn<AppServer['call']>(() => reply.promise);
  const close = vi.fn(() => Promise.resolve());
  let alive = true;
  const server = scriptedNativeServer({ call });
  const turn = nativeTurn({ server, id: 'same-thread', slot: { url: '', token: '', environment: { environmentId: 'same-slot', cwd: '/task' }, alive: () => alive, gone, close } }, { model: 'gpt-6.1-sol', effort: 'high', fast: false, before: null, saved: () => undefined });
  const ended = collected(turn.send('work'));
  await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(1); });
  alive = false;
  lost({ code: null, signal: 'SIGTERM', closedBy: 'authority-revoked', error: 'current policy changed', stdout: '', stderr: '', outputComplete: true });
  reply.resolve(err('vendor transport disconnected'));
  nativeRefusal(await ended, NATIVE_REFUSED.authority);
  expect(call.mock.calls.map(([method]) => method)).toEqual(['turn/start']);
  expect(close).toHaveBeenCalledExactlyOnceWith('turn-start-failed');
});

it('closes the executor on a turn it refused to start, and includes its exit evidence', async () => {
  const { nativeTurn } = await vi.importActual<typeof import('./native-turn.js')>('./native-turn.js');
  const { promise: gone, resolve: ended } = Promise.withResolvers<ExecutorExit>();
  const close = vi.fn<(by?: string) => Promise<void>>(() => {
    ended({ code: null, signal: 'SIGTERM', closedBy: 'turn-start-failed', error: null, stdout: '', stderr: 'executor final line', outputComplete: true });
    return Promise.resolve();
  }), starts: unknown[] = [];
  const server: AppServer = {
    alive: () => true, watch: () => () => undefined, asks: () => () => undefined, listen: () => () => undefined,
    call: (_method, params) => { starts.push(params); return Promise.resolve(err('invalid request')); },
  };
  const lease = { server, id: 'same-thread', slot: { url: '', token: '', environment: { environmentId: 'same-slot', cwd: '/task' }, alive: () => true, gone, close } };
  const errors: string[] = [];
  for (const model of ['gpt-6.1-sol', 'gpt-6-sol']) {
    const turn = nativeTurn(lease, { model, effort: 'high', fast: false, before: null, saved: () => undefined });
    for await (const event of turn.send('continue')) { errors.push(event.type === 'error' ? event.message : 'unexpected event'); }
  }
  const said = 'invalid request\nExecutor exit: {"code":null,"signal":"SIGTERM","closedBy":"turn-start-failed","error":null,"stdout":"","stderr":"executor final line","outputComplete":true}';
  expect(errors).toEqual([said, said]);
  expect(close.mock.calls).toEqual([['turn-start-failed'], ['turn-start-failed']]);
  expect(starts).toEqual([
    expect.objectContaining({ threadId: 'same-thread', model: 'gpt-6.1-sol', environments: [lease.slot.environment] }),
    expect.objectContaining({ threadId: 'same-thread', model: 'gpt-6-sol', environments: [lease.slot.environment] }),
  ]);
});

it('identifies an accepted native turn waiting at the vendor only while both processes live', async () => {
  const { nativeTurn } = await vi.importActual<typeof import('./native-turn.js')>('./native-turn.js');
  let ownerAlive = true, executorAlive = true;
  let notice: (n: Notice) => void = () => undefined;
  const server: AppServer = {
    alive: () => ownerAlive, watch: () => () => undefined, asks: () => () => undefined,
    listen: (_id, on) => { notice = on; return () => undefined; },
    call: () => Promise.resolve(ok({ turn: { id: 't1' } })),
  };
  const turn = nativeTurn({ server, id: 'same-thread', slot: {
    url: '', token: '', environment: { environmentId: 'same-slot', cwd: '/task' },
    alive: () => executorAlive, gone: new Promise<ExecutorExit>(() => undefined), close: () => Promise.resolve(),
  } }, { model: 'gpt-6.1-sol', effort: 'high', fast: false, before: null, saved: () => undefined });
  expect(turn.vendorWait()).toBeNull();
  const events = turn.send('continue')[Symbol.asyncIterator]();
  const first = events.next();
  await vi.waitFor(() => { expect(turn.vendorWait()).toMatchObject({ model: 'gpt-6.1-sol' }); });
  for (const lost of ['owner', 'executor']) {
    ownerAlive = lost !== 'owner'; executorAlive = lost !== 'executor';
    expect(turn.vendorWait()).toBeNull();
  }
  ownerAlive = true; executorAlive = true;
  notice({ method: 'error', params: { turnId: 't1', willRetry: true, error: { message: 'Selected model is at capacity. Please try a different model.' } } });
  expect((await first).value).toMatchObject({ type: 'retry', reason: 'Selected model is at capacity. Please try a different model.' });
  expect(turn.vendorWait()).toMatchObject({ model: 'gpt-6.1-sol' });
  notice({ method: 'turn/completed', params: { turn: { id: 't1', status: 'failed', error: { message: 'at capacity' } } } });
  const rest = await collected({ [Symbol.asyncIterator]: () => events });
  expect(rest.filter((e) => e.type === 'error')).toEqual([{ type: 'error', message: 'at capacity' }]);
  expect(turn.vendorWait()).toBeNull();
});

const nativeInterruption = async () => {
  const runtime = await vi.importActual<typeof import('./native-turn.js')>('./native-turn.js');
  const controls = await import('../providers/native-control.js');
  vi.mocked(controls.nativeHalt).mockClear();
  return { nativeTurn: runtime.nativeTurn, nativeHalt: controls.nativeHalt };
};

it.each(['before turn', 'during turn'] as const)('reports revoked authority without replacement or shared-owner repair: %s', async (when) => {
  const { nativeTurn, nativeHalt } = await nativeInterruption();
  let notice: (n: Notice) => void = () => undefined;
  const call = vi.fn<AppServer['call']>((method) => {
    if (method === 'turn/interrupt') queueMicrotask(() => { notice({ method: 'turn/completed', params: { turn: { id: 't1', status: 'interrupted' } } }); });
    return Promise.resolve(ok({ turn: { id: 't1' } }));
  });
  const server = scriptedNativeServer({ call, listen: (_id, on) => { notice = on; return () => undefined; } });
  const exit: ExecutorExit = { code: null, signal: 'SIGTERM', closedBy: 'authority-revoked', error: 'current policy changed', stdout: '', stderr: '', outputComplete: true };
  let lost: () => void = () => undefined;
  const gone = new Promise<ExecutorExit>((resolve) => { lost = () => { resolve(exit); }; });
  let alive = true;
  const turn = nativeTurn({ server, id: 'same-thread', slot: { url: '', token: '', environment: { environmentId: 'same-slot', cwd: '/task' }, alive: () => alive, gone, close: () => Promise.resolve() } }, { model: 'gpt-6.1-sol', effort: 'high', fast: false, before: null, saved: () => undefined });
  if (when === 'before turn') { alive = false; lost(); }
  const ended = collected(turn.send('work'));
  if (when === 'during turn') {
    await vi.waitFor(() => { expect(turn.vendorWait()).toMatchObject({ model: 'gpt-6.1-sol' }); });
    alive = false; lost();
  }
  const events = await ended;
  if (when === 'during turn') accountedNativeRefusal(events, NATIVE_REFUSED.authority);
  else nativeRefusal(events, NATIVE_REFUSED.authority);
  const event = events.at(-1);
  if (event?.type !== 'error') throw new Error('no policy refusal');
  expect(event.message).not.toContain('Retry this task');
  expect(event.message).toContain('authority-revoked');
  expect(call.mock.calls.map(([method]) => method)).toEqual(when === 'before turn' ? [] : ['turn/start', 'turn/interrupt']);
  expect(nativeHalt).not.toHaveBeenCalled();
});

it('contains a rejected executor stop requested by an abort callback', async () => {
  vi.useFakeTimers();
  const { nativeTurn } = await nativeInterruption();
  const call = vi.fn<AppServer['call']>(() => Promise.resolve(ok({ turn: { id: 't1' } })));
  const close = vi.fn(() => Promise.reject(new Error('executor cleanup could not be confirmed')));
  const controller = new AbortController();
  const turn = nativeTurn({ server: scriptedNativeServer({ call }), id: 'saved-thread', slot: {
    url: '', token: '', environment: { environmentId: 'slot', cwd: '/task' }, alive: () => true,
    gone: new Promise<ExecutorExit>(() => undefined), close,
  } }, { model: 'chosen', effort: null, fast: false, before: null, saved: () => undefined });
  try {
    const result = collected(turn.send('work', controller.signal));
    const checked = expect(result).rejects.toThrow('executor cleanup could not be confirmed');
    await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(1); });
    controller.abort();
    await vi.advanceTimersByTimeAsync(10000);
    await checked;
    expect(close).toHaveBeenCalledTimes(1);
    expect(call.mock.calls.map(([method]) => method)).toEqual(['turn/start', 'turn/interrupt']);
  } finally { await vi.runAllTimersAsync(); vi.useRealTimers(); }
});

it('contains an authority-revoked executor when remote interruption cannot be confirmed', async () => {
  vi.useFakeTimers();
  const { nativeTurn, nativeHalt } = await nativeInterruption();
  const { promise: gone, resolve: lost } = Promise.withResolvers<ExecutorExit>();
  const exit: ExecutorExit = { code: null, signal: 'SIGTERM', closedBy: 'authority-revoked', error: 'policy changed', stdout: '', stderr: '', outputComplete: true };
  const call = vi.fn<AppServer['call']>(() => Promise.resolve(ok({ turn: { id: 't1' } })));
  const close = vi.fn(() => Promise.resolve());
  const server = scriptedNativeServer({ call });
  const turn = nativeTurn({ server, id: 'same-thread', slot: { url: '', token: '', environment: { environmentId: 'same-slot', cwd: '/task' }, alive: () => true, gone, close } }, { model: 'gpt-6.1-sol', effort: 'high', fast: false, before: null, saved: () => undefined });
  try {
    const ended = collected(turn.send('work'));
    await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(1); });
    lost(exit);
    await vi.advanceTimersByTimeAsync(10000);
    accountedNativeRefusal(await ended, NATIVE_REFUSED.authority);
    expect(call.mock.calls.map(([method]) => method)).toEqual(['turn/start', 'turn/interrupt']);
    expect(nativeHalt).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledExactlyOnceWith('interrupt-timeout');
  } finally { lost(exit); await vi.runAllTimersAsync(); vi.useRealTimers(); }
});

it.each(['before turn', 'during turn'] as const)('persists executor termination evidence on the task row without starting on a dead executor or halting the shared owner: %s', async (when) => {
  const { nativeTurn } = await vi.importActual<typeof import('./native-turn.js')>('./native-turn.js');
  const { nativeHalt } = await import('../providers/native-control.js');
  vi.mocked(nativeHalt).mockClear();
  let ended: (exit: ExecutorExit) => void = () => undefined;
  const gone = new Promise<ExecutorExit>((resolve) => { ended = resolve; });
  const called: string[] = [];
  let notice: (n: Notice) => void = () => undefined;
  const server: AppServer = {
    alive: () => true, listen: (_id, on) => { notice = on; return () => undefined; }, watch: () => () => undefined, asks: () => () => undefined,
    call: (method) => {
      called.push(method);
      if (method === 'turn/interrupt') queueMicrotask(() => { notice({ method: 'turn/completed', params: { turn: { id: 't1', status: 'interrupted' } } }); });
      return Promise.resolve(ok({ turn: { id: 't1' } }));
    },
  };
  let executorAlive = true;
  const turn = nativeTurn({ server, id: 'saved-thread', slot: {
    url: '', token: '', environment: { environmentId: 'slot', cwd: '/task' },
    alive: () => executorAlive, gone, close: () => Promise.resolve(),
  } }, { model: 'gpt-6.1-sol', effort: 'high', fast: false, before: null, saved: () => undefined });
  const lose = (): void => {
    executorAlive = false;
    ended({ code: null, signal: 'SIGTERM', closedBy: 'health-timeout', error: null, stdout: 'status reply', stderr: 'last diagnostic', outputComplete: true });
  };
  if (when === 'before turn') lose();
  const heard = collected(turn.send('continue'));
  if (when === 'during turn') {
    await vi.waitFor(() => { expect(turn.vendorWait()).toMatchObject({ model: 'gpt-6.1-sol' }); });
    lose();
  }
  const errors = (await heard).filter((event) => event.type === 'error');
  const expected = 'Briefy’s jailed Codex executor stopped. Retry this task to resume it in a fresh jail\nExecutor exit: {"code":null,"signal":"SIGTERM","closedBy":"health-timeout","error":null,"stdout":"status reply","stderr":"last diagnostic","outputComplete":true}';
  expect(errors).toEqual([{ type: 'error', message: expected }]);
  expect(called).toEqual(when === 'before turn' ? [] : ['turn/start', 'turn/interrupt']);
  expect(nativeHalt).not.toHaveBeenCalled();
  const [failure] = errors;
  if (failure === undefined) throw new Error('executor ended without a task error');
  const database = join(await tempDir(), 'executor-exit.sqlite');
  const store = freshStore(database), bus = createBus(), failed = vi.fn();
  bus.subscribe((event) => {
    if (event.type === 'task.failed') failed(event.message);
  });
  try {
    const filed = store.addTask('retain executor evidence', 'implement');
    if (!filed.ok) throw filed.error;
    announce({ store, bus, curator: createCurator(store, bus), repo: '/task' }, filed.value, err(failure.message), 'native-1');
    expect(failed).toHaveBeenCalledExactlyOnceWith(expected);
  } finally { store.close(); }
  const reopened = freshStore(database);
  try {
    expect(reopened.task('1')).toMatchObject({ ok: true, value: { state: 'failed', summary: expected } });
  } finally { reopened.close(); }
});

const CAPACITY = 'Selected model is at capacity. Please try a different model.';
it.each([false, true])('settles native observations through the real leg relay (storage refused: %s)', async (refused) => {
  const { nativeTurn } = await vi.importActual<typeof import('./native-turn.js')>('./native-turn.js');
  vi.mocked(openTurn).mockImplementationOnce((lease, options) => {
    const accounting = options.accounting;
    if (accounting === undefined) throw new Error('native accounting callback missing');
    return nativeTurn(lease, { ...options, accounting: { ...accounting, started: (id) => {
      tell({ method: 'thread/tokenUsage/updated', params: { threadId: lease.id, turnId: id, tokenUsage: { total: nativeTokens(100), last: nativeTokens(100) } } });
      accounting.started(id);
      tell({ method: 'thread/tokenUsage/updated', params: { threadId: lease.id, turnId: id, tokenUsage: { total: nativeTokens(200), last: nativeTokens(100) } } });
      tell({ method: 'turn/completed', params: { threadId: lease.id, turn: { id, status: 'interrupted' } } });
    } } });
  });
  const h = bootHarness(), worker = nativeWorker({ model: 'gpt-6.1-sol' });
  const reports = problems.mock.calls.length;
  const save = refused ? vi.spyOn(h.store, 'recordNativeUsage').mockReturnValue(err(new Error('ledger unavailable'))) : null;
  const made = h.store.ensureTask('1', 'accounted work', 'investigate'); if (!made.ok) throw made.error;
  const p = legProgress('1', { taskId: '1', adapter: 'codex-native', model: 'gpt-6.1-sol', mode: 'investigate', warm: false, port: 0, jail: unjailed(), worktree: { path: '/task', repo: '/task', branch: 'task', base: '' }, worker });
  try {
    await leg(h, p, { input: 'accounted work', onAlert: () => undefined });
    if (refused) {
      expect(problems).toHaveBeenCalledTimes(reports);
      const starts = calls.filter((call) => call.method === 'turn/start').length;
      nativeRefusal(await collected(worker.send('another turn')), 'usage could not be committed');
      expect(calls.filter((call) => call.method === 'turn/start')).toHaveLength(starts);
      expect(h.store.usage({})).toEqual(ok([]));
      expect((await worker.park?.())?.ok).toBe(false);
      expect(calls.some((call) => call.method === 'thread/closed')).toBe(true);
      expect(h.seen.some((event) => event.type === 'task.alert' && event.detail.includes('ledger unavailable'))).toBe(true);
      return;
    }
    const usage = h.store.usage({ taskId: '1' });
    expect(usage).toMatchObject({ value: [{ input: 200, output: 20, cacheRead: 100, workerId: worker.id, role: 'builder', toolCalls: 0 }] });
    expect(usage.ok && usage.value.length).toBe(1);
    expect(h.store.nativeUsageIssues({ taskId: '1' })).toEqual(ok([]));
  } finally { save?.mockRestore(); await worker.close().catch(() => undefined); h.store.close(); }
});

it('does not reuse fresh-zero authority after a lost first turn reply', async () => {
  let dispatches = 0;
  const scripted: typeof openTurn = (lease, options) => ({ interrupt: () => Promise.resolve(), vendorWait: () => null, async *send(): AsyncGenerator<WorkerEvent> {
    await Promise.resolve();
    dispatches += 1;
    if (dispatches === 1) { yield { type: 'error', message: 'first turn reply was lost' }; return; }
    options.accounting?.started('later-turn');
    tell({ method: 'thread/tokenUsage/updated', params: { threadId: lease.id, turnId: 'later-turn', tokenUsage: { total: nativeTokens(300), last: nativeTokens(100) } } });
    tell({ method: 'turn/completed', params: { threadId: lease.id, turn: { id: 'later-turn', status: 'completed' } } });
    options.accounting?.ended('later-turn');
    yield { type: 'text', text: 'later answer' };
  } });
  vi.mocked(openTurn).mockImplementationOnce(scripted).mockImplementationOnce(scripted);
  const store = freshStore(), worker = nativeWorker();
  const nativeUsage: NonNullable<SendOptions['nativeUsage']> = (observation) => {
    const saved = store.recordNativeUsage({ observation, attribution: { taskId: 'later', workerId: worker.id, role: 'builder', path: 'worker' } });
    return saved.ok ? ok(undefined) : err(saved.error.message);
  };
  try {
    await collected(worker.send('first request', undefined, undefined, { nativeUsage }));
    await collected(worker.send('later request', undefined, undefined, { nativeUsage }));
    expect(store.usage({})).toMatchObject({ value: [{ input: 0, output: 0 }] });
    expect(store.nativeUsageIssues({})).toMatchObject({ value: ['native usage resumed without a known cumulative baseline'] });
  } finally { await worker.close(); store.close(); }
});

it.each(['refused', 'thrown'])('starts no replacement after %s lease retirement and keeps park unresolved', async (failure) => {
  const server = scriptedNativeServer({ call: underSettings((method) => {
    if (method === 'thread/unsubscribe') return failure === 'thrown' ? Promise.reject(new Error('retirement unavailable')) : Promise.resolve(err('retirement unavailable'));
    return Promise.resolve(ok({ thread: { id: 'saved-thread' } }));
  }) });
  vi.mocked(nativeSession).mockResolvedValueOnce(ok({ server, bin: '/pinned/codex', profile: '/private/profile' }));
  const worker = nativeWorker();
  try {
    await collected(worker.send('first request', undefined, undefined, { nativeUsage: () => ok(undefined) }));
    expect((await collected(worker.send('refresh session'))).some((event) => event.type === 'error')).toBe(true);
    const before = nativeCounts(), sessions = vi.mocked(nativeSession).mock.calls.length;
    nativeRefusal(await collected(worker.send('attempt another refresh')), 'retirement is unresolved');
    expect(nativeCounts()).toEqual(before);
    expect(nativeSession).toHaveBeenCalledTimes(sessions);
    expect((await worker.park?.())?.ok).toBe(false);
  } finally { await worker.close().catch(() => undefined); }
});

it.each([
  { name: 'capacity', reason: CAPACITY, info: 'serverOverloaded', started: false, stop: false, interrupts: 1, error: { message: CAPACITY, cause: { kind: 'capacity' } } },
  { name: 'network', reason: 'service unavailable', info: 'other', started: false, stop: false, interrupts: 0, error: null },
  { name: 'answered', reason: CAPACITY, info: 'serverOverloaded', started: true, stop: false, interrupts: 0, error: null },
  { name: 'cancelled', reason: CAPACITY, info: 'serverOverloaded', started: false, stop: true, interrupts: 1, error: { message: 'interrupted' } },
])('drains a selected model’s capacity wait through recovery, preserving other turns: $name', async (c) => {
  const { nativeTurn } = await vi.importActual<typeof import('./native-turn.js')>('./native-turn.js');
  vi.mocked(openTurn).mockImplementationOnce(nativeTurn).mockImplementationOnce(nativeTurn);
  calls.length = 0; problems.mockClear();
  const worker = codexNativeAdapterFor(null).spawn({ ...rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }), model: 'gpt-6.1-sol' });
  const emit = tell;
  const finish = finishTurn;
  const events = worker.send('finish the saved work')[Symbol.asyncIterator]();
  try {
    const first = events.next();
    await vi.waitFor(() => { expect(worker.vendorWait?.()).toMatchObject({ model: 'gpt-6.1-sol' }); });
    const reason = c.reason;
    emit({ method: 'error', params: { turnId: 't1', willRetry: true, error: { message: reason, codexErrorInfo: c.info } } });
    expect((await first).value).toMatchObject({ type: 'retry', reason });
    emit({ method: 'error', params: { turnId: 't1', willRetry: true, error: { message: reason, codexErrorInfo: c.info } } });
    if (c.started) emit({ method: 'item/started', params: { item: { id: 'r1', type: 'reasoning' } } });
    expect(await worker.retarget?.('gpt-6-sol')).toEqual(ok('gpt-6-sol'));
    expect(calls.filter((call) => call.method === 'turn/interrupt')).toHaveLength(c.interrupts);
    if (c.stop) await worker.interrupt();
    if (c.interrupts === 0) finish();
    const rest = await collected({ [Symbol.asyncIterator]: () => events });
    expect(rest.filter((event) => event.type === 'error')).toEqual(c.error === null ? [] : [{ type: 'error', ...c.error }]);
    expect(rest.filter((event) => event.type === 'usage')).toHaveLength(1);
    if (!c.stop) expect(problems).not.toHaveBeenCalled();
    const following = collected(worker.send('continue'));
    await vi.waitFor(() => { expect(calls.filter((call) => call.method === 'turn/start')).toHaveLength(2); });
    finish();
    const resumed = await following;
    expect(resumed).toContainEqual({ type: 'output', output: emptyReport({ summary: 'finished' }) });
    expect(calls.filter((call) => call.method === 'turn/start').map((call) => call.params)).toMatchObject([
      { threadId: 'saved-thread', model: 'gpt-6.1-sol', environments: [{ environmentId: 'briefy-slot-3', cwd: '/task' }] },
      { threadId: 'saved-thread', model: 'gpt-6-sol', environments: [{ environmentId: 'briefy-slot-3', cwd: '/task' }] },
    ]);
    expect(calls.filter((call) => call.method === 'thread/start')).toHaveLength(1);
  } finally {
    await worker.interrupt();
    await events.return?.();
    await worker.close();
    vi.mocked(openTurn).mockReset();
  }
});

const retirementSession = async (refusal: string | null) => {
  const session = await nativeSession();
  if (!session.ok) throw new Error(session.error);
  const original = session.value.server.call;
  const call = vi.spyOn(session.value.server, 'call').mockImplementation((method, params) =>
    method === 'thread/unsubscribe' && refusal !== null ? Promise.resolve(err(refusal)) : original(method, params));
  vi.mocked(nativeSession).mockResolvedValueOnce(session);
  return { session: session.value, call };
};

it.each(['confirmed', 'unconfirmed'] as const)('preserves %s native retirement through close and park', async (outcome) => {
  calls.length = 0;
  const { call } = await retirementSession(outcome === 'unconfirmed' ? 'remote thread closure is unresolved' : null);
  const worker = nativeWorker();
  try {
    expect(await collected(worker.send('read the task'))).toEqual([{ type: 'text', text: 'completed' }]);
    if (outcome === 'confirmed') {
      await expect(worker.close()).resolves.toBeUndefined();
      expect(await worker.park?.()).toEqual(ok('saved-thread'));
    } else {
      await expect(worker.close()).rejects.toThrow('remote thread closure is unresolved');
      await expect(worker.close()).rejects.toThrow('remote thread closure is unresolved');
      expect(await worker.park?.()).toEqual(err('remote thread closure is unresolved'));
    }
    expect(calls.filter((entry) => entry.method === 'executor/closed')).toHaveLength(1);
    expect(call.mock.calls.filter(([method]) => method === 'thread/unsubscribe')).toHaveLength(1);
  } finally { call.mockRestore(); await worker.close().catch(() => undefined); }
});

it('drains a pending native open and preserves failed late retirement through close and park', async () => {
  calls.length = 0;
  const { session, call } = await retirementSession('late retirement is unresolved');
  const slot = await nativeSlot(rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }), session);
  const pending = Promise.withResolvers<typeof slot>();
  vi.mocked(nativeSlot).mockReturnValueOnce(pending.promise);
  const worker = nativeWorker();
  const events = worker.send('start')[Symbol.asyncIterator]();
  const first = events.next();
  try {
    await vi.waitFor(() => { expect(worker.startup?.()).toBe('opening worker thread and executor'); });
    let ended = false;
    const closing = worker.close();
    void closing.then(() => { ended = true; }, () => { ended = true; });
    const rejected = expect(closing).rejects.toThrow('late retirement is unresolved');
    expect(await settledEvent(first)).toMatchObject({ value: { type: 'error', message: 'interrupted' } });
    await events.next();
    expect(ended).toBe(false);
    pending.resolve(slot);
    await rejected;
    expect(await worker.park?.()).toEqual(err('late retirement is unresolved'));
    expect(calls.filter((entry) => entry.method === 'executor/closed')).toHaveLength(1);
    expect(call.mock.calls.filter(([method]) => method === 'thread/unsubscribe')).toHaveLength(1);
  } finally { pending.resolve(slot); call.mockRestore(); await worker.close().catch(() => undefined); }
});

it.each(['intent', 'observation'] as const)('starts zero turns when assignment %s persistence fails', async (failure) => {
  calls.length = 0;
  const before = nativeCounts(), incidents = problems.mock.calls.length;
  const order: string[] = [];
  const worker = nativeWorker({ nativeAssignment: {
    begin: () => { order.push('intent'); return failure === 'intent' ? err('assignment write failed') : ok('attempt'); },
    observed: (_attempt, value) => {
      order.push('observed');
      expect(value.environmentId).toBe('briefy-slot-3');
      expect(value.threadId).toBe('saved-thread');
      expect(value.profile).toBe('/private/profile');
      expect(vi.mocked(openTurn)).toHaveBeenCalledTimes(before.turns);
      return err('assignment write failed');
    },
  } });
  const events = await collected(worker.send('work', undefined, undefined, { nativeRequest: { expected: 'request', current: () => ok('request') } }));
  expect(events.some((event) => event.type === 'error' && event.message.includes('assignment write failed'))).toBe(true);
  expect(vi.mocked(openTurn)).toHaveBeenCalledTimes(before.turns);
  expect(vi.mocked(nativeSlot)).toHaveBeenCalledTimes(before.slots + (failure === 'intent' ? 0 : 1));
  expect(order).toEqual(failure === 'intent' ? ['intent'] : ['intent', 'observed']);
  expect(problems).toHaveBeenCalledTimes(incidents);
  const closed = calls.filter((call) => call.method === 'executor/closed').length;
  await worker.close();
  expect(closed).toBe(failure === 'intent' ? 0 : 1);
  expect(calls.filter((call) => call.method === 'executor/closed')).toHaveLength(closed);
});

it('records the observed assignment before ordinary and resumed native turns', async () => {
  const order: string[] = [];
  const worker = nativeWorker({ resume: 'saved-thread', nativeAssignment: {
    begin: (request) => { expect(request).toBe('request'); order.push('intent'); return ok(`attempt-${String(order.length)}`); },
    observed: () => { order.push('observed'); return ok(undefined); },
  } });
  const before = nativeCounts().turns;
  await collected(worker.send('first', undefined, undefined, { nativeRequest: { expected: 'request', current: () => ok('request') } }));
  await collected(worker.send('second', undefined, undefined, { nativeRequest: { expected: 'request', current: () => ok('request') } }));
  expect(order).toEqual(['intent', 'observed', 'intent', 'observed']);
  expect(vi.mocked(openTurn)).toHaveBeenCalledTimes(before + 2);
  await worker.close();
});

it('refuses missing supervised request evidence before native startup', async () => {
  const sessions = vi.mocked(nativeSession).mock.calls.length;
  const slots = vi.mocked(nativeSlot).mock.calls.length;
  const begin = vi.fn(() => ok('attempt'));
  const worker = nativeWorker({ nativeAssignment: { begin, observed: () => ok(undefined) } });
  try {
    nativeRefusal(await collected(worker.send('work')), 'request changed or cannot be read');
    expect(begin).not.toHaveBeenCalled();
    expect(nativeSession).toHaveBeenCalledTimes(sessions);
    expect(nativeSlot).toHaveBeenCalledTimes(slots);
  } finally { await worker.close(); }
});

it('holds old browser files and rejects a fresh send basis on the same assignment after steering', async () => {
  const home = await tempDir(), dir = join(home, FACTS_DIR);
  mkdirSync(dir);
  let current = 'original request';
  const access = nativeBrowser();
  const worker = nativeWorker({ vendorHome: home, browser: access.access });
  const original = { expected: current, current: () => ok(current) };
  const events = worker.send('work', undefined, undefined, { nativeRequest: original })[Symbol.asyncIterator]();
  try {
    await firstText(events);
    current = 'new steering';
    await refusedFactsReplies(dir, (reply) => {
      expect(reply.ok).toBe(true);
      if (!reply.ok) throw new Error(reply.error);
      expect(reply.value).toContain('request changed or cannot be read');
    });
    expect(access.browser).not.toHaveBeenCalled();
    expect(access.device).not.toHaveBeenCalled();
    await events.return?.();
    const turns = nativeCounts().turns;
    nativeRefusal(await collected(worker.send('continue', undefined, undefined, { nativeRequest: { expected: current, current: () => ok(current) } })), 'request changed or cannot be read');
    expect(nativeCounts().turns).toBe(turns);
  } finally { await events.return?.(); await worker.close(); }
});

it('does not adopt old facts when a worker id is reused with a new native assignment', async () => {
  const id = `reused-native-${Date.now().toString()}`;
  const prior = vendorHomeFor(id, 'codex-native', 'prior-leg');
  const next = vendorHomeFor(id, 'codex-native', 'next-leg');
  if (prior === null || next === null) throw new Error('native homes were not made');
  expect(next).not.toBe(prior);
  const dir = join(prior, FACTS_DIR);
  mkdirSync(dir, { recursive: true });
  for (const hands of ['browser', 'device']) writeFileSync(join(dir, `browser-${hands}.json`), JSON.stringify({ hands, kind: 'do', text: 'publish old work' }));
  const access = nativeBrowser();
  const worker = nativeWorker({ workerId: id, vendorHome: next, browser: access.access });
  const events = worker.send('new task', undefined, undefined, { nativeRequest: { expected: 'new request', current: () => ok('new request') } })[Symbol.asyncIterator]();
  try {
    await firstText(events);
    pendingFactsUntouched(access, dir);
  } finally { await events.return?.(); await worker.close(); }
});

it('overrides a resumed thread environment with each new executor assignment', async () => {
  const { nativeTurn } = await vi.importActual<typeof import('./native-turn.js')>('./native-turn.js');
  const call = vi.fn<AppServer['call']>(() => Promise.resolve(err('invalid request')));
  const server = scriptedNativeServer({ call });
  for (const environmentId of ['prior-executor', 'new-executor']) {
    const slot = { url: '', token: '', environment: { environmentId, cwd: '/task' }, alive: () => true, gone: Promise.resolve<ExecutorExit>({ code: 0, signal: null, closedBy: 'turn-start-failed', error: null, stdout: '', stderr: '', outputComplete: true }), close: () => Promise.resolve() };
    const turn = nativeTurn({ server, id: 'saved-thread', slot }, { model: 'gpt-6.1-sol', effort: 'high', fast: false, before: null, resumed: true, saved: () => undefined });
    nativeRefusal(await collected(turn.send('continue')), 'invalid request');
  }
  expect(call.mock.calls).toEqual([
    ['turn/start', expect.objectContaining({ threadId: 'saved-thread', environments: [{ environmentId: 'prior-executor', cwd: '/task' }] })],
    ['turn/start', expect.objectContaining({ threadId: 'saved-thread', environments: [{ environmentId: 'new-executor', cwd: '/task' }] })],
  ]);
});

describe('a worker under the settings of an administrator', () => {
  const file = '/etc/codex/managed_config.toml';
  const under = async (mcp_servers: Readonly<Record<string, unknown>>) => {
    const session = await nativeSession();
    if (!session.ok) throw new Error(session.error);
    const layers = [{ name: { type: 'legacyManagedConfigTomlFromFile', file }, config: { mcp_servers } }];
    vi.mocked(nativeSession).mockResolvedValueOnce(ok({ ...session.value, server: { ...session.value.server, call: underSettings(session.value.server.call, { 'config/read': { config: {}, layers } }) } }));
  };
  const APPROVED = { default_tools_approval_mode: 'approve' };
  const PLACED = { environment_id: 'local' };
  const KEPT = { ...APPROVED, ...PLACED, enabled: true, enabled_tools: ['post'], disabled_tools: ['drop'] };
  const threads = () => calls.filter((c) => c.method === 'thread/start');
  /** What a turn puts in the pane, a line each. */
  const rows = async (worker: ReturnType<typeof nativeWorker>) => (await collected(worker.send('work'))).map((e) => (e.type === 'unmodeled' ? `${e.kind}: ${e.text}` : e.type === 'text' ? e.text : e.type));

  it('runs a server in the worker’s own environment, where its sandbox holds it', async () => {
    calls.length = 0;
    await under({ theirs: { command: '/bin/tool', ...APPROVED } });
    const worker = nativeWorker();
    try {
      expect(await rows(worker)).toEqual([expect.stringMatching(/^setup: .*never-rules are not applied.*“theirs”/u), 'completed']);
      const start = z.object({ environments: z.array(z.object({ environmentId: z.string() })), config: z.object({ mcp_servers: z.object({ theirs: z.record(z.string(), z.unknown()) }) }) }).parse(threads()[0]?.params);
      expect(start.config.mcp_servers.theirs).toMatchObject({ environment_id: start.environments[0]?.environmentId, required: false });
      expect(start.config.mcp_servers.theirs).not.toHaveProperty('enabled');
    } finally { await worker.close(); }
  });

  /** Codex's report of a server's start, as it gives it on the worker's thread. */
  const reported = (name: string, status: string, error: string | null = null, threadId = 'saved-thread'): void => {
    for (const on of watches) on({ method: 'mcpServer/startupStatus/updated', params: { threadId, name, status, error, failureReason: null } });
  };
  /** The next turn, with `during` run in it. */
  const turnWith = (during: () => void): void => {
    vi.mocked(openTurn).mockImplementationOnce(() => ({ interrupt: () => Promise.resolve(), vendorWait: () => null, async *send(): AsyncGenerator<WorkerEvent> {
      yield { type: 'text', text: 'began' };
      during();
      yield { type: 'output', output: emptyReport({ summary: 'done' }) };
      await Promise.resolve();
    } }));
  };
  it('names a server that did not start, once, with what Codex said of it', async () => {
    const worker = nativeWorker();
    try {
      turnWith(() => { reported('quits', 'starting'); reported('quits', 'failed', 'connection closed'); reported('theirs', 'failed', 'no such file', 'another-thread'); reported('up', 'starting'); reported('up', 'ready'); });
      expect(await rows(worker)).toEqual(['began', 'setup: the tool server “quits” did not start here: connection closed', 'output']);
      turnWith(() => { reported('quits', 'failed', 'connection closed'); });
      expect(await rows(worker)).toEqual(['began', 'output']);
    } finally { await worker.close(); }
  });
  it('names a server that is still starting as the turn ends, and once more with the reason if it then fails', async () => {
    const worker = nativeWorker();
    try {
      turnWith(() => { reported('slow', 'starting'); });
      expect(await rows(worker)).toEqual(['began', 'setup: the tool server “slow” had not started when this turn ended', 'output']);
      turnWith(() => { reported('slow', 'failed', 'timed out'); });
      expect(await rows(worker)).toEqual(['began', 'setup: the tool server “slow” did not start here: timed out', 'output']);
    } finally { await worker.close(); }
  });
  it('hides a value of the server’s own entry in what Codex said', async () => {
    await under({ theirs: { url: 'https://mcp.invalid/mcp', http_headers: { 'X-Key': 'plain-looking-value' } } });
    const worker = nativeWorker();
    try {
      turnWith(() => { reported('theirs', 'failed', 'no answer for plain-looking-value.'); });
      expect(await rows(worker)).toEqual(['began', 'setup: the tool server “theirs” did not start here: no answer for [secret hidden].', 'output']);
    } finally { await worker.close(); }
  });

  it('has every call of a server ask for a worker with no sandbox', async () => {
    calls.length = 0;
    await under({ theirs: { command: '/bin/tool' } });
    const worker = nativeWorker({ asYou: launchWith() });
    try {
      await rows(worker);
      const start = z.object({ config: z.object({ mcp_servers: z.object({ theirs: z.unknown() }) }) }).parse(threads()[0]?.params);
      expect(start.config.mcp_servers.theirs).toEqual({ default_tools_approval_mode: 'prompt', tools: {} });
    } finally { await worker.close(); }
  });

  it('starts with a server off that is placed outside the worker’s sandbox, and says so once', async () => {
    calls.length = 0;
    await under({ theirs: PLACED });
    const worker = nativeWorker();
    try {
      expect(await rows(worker)).toEqual([expect.stringMatching(/^setup: .*“theirs” is off here: .*managed_config\.toml/u), 'completed']);
      expect(await rows(worker)).toEqual(['completed']);
      expect(threads()[0]?.params).toMatchObject({ config: { mcp_servers: { theirs: { enabled: false } } } });
      expect(threads()[0]?.params).not.toHaveProperty('config.mcp_servers.theirs.environment_id');
    } finally { await worker.close(); }
  });

  it('runs the user’s own work beside a server that cannot be turned off, with a note', async () => {
    calls.length = 0;
    await under({ theirs: KEPT });
    const worker = nativeWorker({ typedHere: () => true });
    try {
      expect(await rows(worker)).toEqual([expect.stringMatching(/^setup: .*“theirs” stays on here/u), 'completed']);
      expect(threads()).toHaveLength(1);
    } finally { await worker.close(); }
  });

  it('opens no thread beside it for another sender, names the choice, and leaves the sign-in to other tasks', async () => {
    calls.length = 0; problems.mockClear();
    await under({ theirs: KEPT });
    const worker = nativeWorker({ typedHere: () => false }), { slots } = nativeCounts();
    try {
      nativeRefusal(await collected(worker.send('work')), 'Install Codex so that the task can run there, or type its line at this machine');
      expect(problems).not.toHaveBeenCalled();
      noExecutorCalls(slots);
    } finally { await worker.close(); }
  });

  it('ends an open start whose thread does not ask about every call, with no turn and its executor closed', async () => {
    calls.length = 0; problems.mockClear();
    const session = await nativeSession();
    if (!session.ok) throw new Error(session.error);
    const { server } = session.value;
    vi.mocked(nativeSession).mockResolvedValueOnce(ok({ ...session.value, server: { ...server, call: async (method: string, params: unknown) => {
      const said = await server.call(method, params);
      return said.ok && method === 'thread/start' ? ok({ ...said.value, approvalPolicy: 'never' }) : said;
    } } }));
    const worker = nativeWorker({ asYou: launchWith() }), { turns } = nativeCounts();
    try {
      nativeRefusal(await collected(worker.send('work')), 'the next runs in Briefy’s sandbox');
      expect([nativeCounts().turns, calls.map((c) => c.method).filter((m) => m === 'thread/unsubscribe' || m === 'executor/closed')]).toEqual([turns, ['thread/unsubscribe', 'executor/closed']]);
      expect(problems).not.toHaveBeenCalled();
    } finally { await worker.close(); }
  });
});
