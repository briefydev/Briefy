import { collectedWorkerEvents as collected } from './native-fixture.js';
import { expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { adapterOf } from '../evals/kit.js';
import { rawSpawn } from './fixture.js';
import { nativeOwner } from './native-owner.js';
import type { WorkerEvent } from './adapter.js';

const setup = (cleanup?: (close: () => Promise<void>) => Promise<Result<void, string>>) => {
  let current = true, active = true;
  const retired = vi.fn(() => { active = false; });
  const failed = vi.fn(() => { active = false; });
  const claim = vi.fn(() => ok({ owns: () => current ? ok(undefined) : err('obsolete generation'), closing: () => { active = false; }, failed, check: () => current && active ? ok(undefined) : err('obsolete generation'), retired }));
  const policy = { sessionAuthority: () => ok(undefined) };
  const bound = nativeOwner({ adapter: 'codex-native', read: claim, ref: () => ({ taskId: '1', workerId: 'same-worker', mode: 'implement' }), policy, cleanup });
  return { bound, claim, retired, failed, revoke: () => { current = false; } };
};
const quietWorker = () => adapterOf(() => async function* (): AsyncGenerator<WorkerEvent> { await Promise.resolve(); yield { type: 'text', text: 'work' }; }).spawn(rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }));


it('forwards a normal native assignment and records confirmation only after successful close', async () => {
  const s = setup();
  const adapter = adapterOf(() => async function* (): AsyncGenerator<WorkerEvent> { yield await Promise.resolve({ type: 'text', text: 'ordinary work' }); });
  const worker = s.bound.wrap(adapter.spawn(rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') })));
  expect(await collected(worker.send('work'))).toEqual([{ type: 'text', text: 'ordinary work' }]);
  expect(s.retired).not.toHaveBeenCalled();
  await worker.close();
  expect(s.retired).toHaveBeenCalledTimes(1);
  expect(s.claim).toHaveBeenCalledTimes(1);
});

it('forwards zero predecessor starts and rejects direct progress publication after revocation', async () => {
  const s = setup();
  const start = vi.fn();
  const worker = s.bound.wrap(adapterOf(() => async function* (): AsyncGenerator<WorkerEvent> { await Promise.resolve(); start(); yield { type: 'text', text: 'obsolete' }; }).spawn(rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') })));
  const bus = createBus();
  const seen: string[] = [];
  bus.subscribe((event) => { seen.push(event.type); });
  const captured = s.bound.bus(bus).forRepo('/r');
  s.revoke();
  expect(s.bound.settings.sessionAuthority?.().ok).toBe(false);
  expect((await collected(worker.send('work'))).map((event) => event.type)).toEqual(['error']);
  expect(start).not.toHaveBeenCalled();
  expect(captured.emit({ type: 'worker.tool', workerId: 'same-worker', taskId: '1', name: 'plan', input: {}, id: 'old', parent: null })).toBeNull();
  expect(seen).toEqual([]);
});

it('holds ownership when close or park cannot confirm retirement', async () => {
  const s = setup();
  const base = quietWorker();
  const worker = s.bound.wrap({ ...base, close: () => Promise.reject(new Error('unresolved close')), park: () => Promise.resolve(err('unresolved park')) });
  await expect(worker.close()).rejects.toThrow('unresolved close');
  expect(await worker.park?.()).toEqual(err('unresolved close'));
  expect(s.retired).not.toHaveBeenCalled();
});

it('rejects stale streamed progress while retaining an observed usage receipt', async () => {
  const s = setup();
  const worker = adapterOf(() => async function* (): AsyncGenerator<WorkerEvent> {
    await Promise.resolve();
    s.revoke();
    yield { type: 'usage', usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, costUsd: 0, window: null, model: null };
    yield { type: 'tool', name: 'plan', input: {}, id: 'old', parent: null };
  }).spawn(rawSpawn({ cwd: '/task', onPermission: () => Promise.resolve('allow') }));
  expect((await collected(s.bound.wrap(worker).send('work'))).map((event) => event.type)).toEqual(['usage', 'error']);
});

it('fails native admission before a lease can begin when the ownership reader is missing or refuses', () => {
  const ref = () => ({ taskId: '1', workerId: 'same-worker', mode: 'implement' as const });
  const policy = { sessionAuthority: () => ok(undefined) };
  expect(() => nativeOwner({ adapter: 'codex-native', read: undefined, ref, policy })).toThrow('ownership reader is unavailable');
  expect(() => nativeOwner({ adapter: 'codex-native', read: () => err('another owner holds this task'), ref, policy })).toThrow('another owner holds this task');
});

it.each(['confirmed', 'failed'] as const)('joins local child cleanup before recording %s retirement', async (outcome) => {
  const sweep = Promise.withResolvers<Result<void, string>>();
  const s = setup(async (close) => { await close(); return sweep.promise; });
  const base = quietWorker();
  const closing = s.bound.wrap(base).close();
  const checked = outcome === 'confirmed' ? expect(closing).resolves.toBeUndefined() : expect(closing).rejects.toThrow('local cleanup is unresolved');
  await Promise.resolve();
  expect(s.retired).not.toHaveBeenCalled();
  sweep.resolve(outcome === 'confirmed' ? ok(undefined) : err('local cleanup is unresolved'));
  await checked;
  expect(s.retired).toHaveBeenCalledTimes(outcome === 'confirmed' ? 1 : 0);
  expect(s.failed).toHaveBeenCalledTimes(outcome === 'confirmed' ? 0 : 1);
});

it('keeps terminal evidence authority during close without admitting actions, then fences obsolete evidence', async () => {
  const cleanup = Promise.withResolvers<Result<void, string>>();
  const s = setup(async (close) => { await close(); return cleanup.promise; });
  const base = quietWorker();
  const closing = s.bound.wrap(base).close();
  expect(s.bound.settings.sessionAuthority?.().ok).toBe(false);
  expect(s.bound.owns().ok).toBe(true);
  cleanup.resolve(ok(undefined));
  await closing;
  expect(s.bound.owns().ok).toBe(true);
  s.revoke();
  expect(s.bound.owns().ok).toBe(false);
});

it('keeps confirmed retirement when park has no saved session to return', async () => {
  const s = setup();
  const worker = s.bound.wrap({ ...quietWorker(), park: () => Promise.resolve(err('no saved session')) });
  expect(await worker.park?.()).toEqual(err('no saved session'));
  expect(s.retired).toHaveBeenCalledTimes(1);
  expect(s.failed).not.toHaveBeenCalled();
});

it('closes and retires nothing for a worker that has no session to park on yet, and its assignment goes on', async () => {
  const s = setup();
  const close = vi.fn(() => Promise.resolve());
  const worker = s.bound.wrap({ ...quietWorker(), close, kept: () => null, park: () => Promise.resolve(err('no session yet')) });
  expect(await worker.park?.()).toEqual(err('no session yet'));
  expect([close.mock.calls.length, s.retired.mock.calls.length, s.failed.mock.calls.length]).toEqual([0, 0, 0]);
  expect(s.bound.settings.sessionAuthority?.().ok).toBe(true);
  expect(await collected(worker.send('work'))).toEqual([{ type: 'text', text: 'work' }]);
  await worker.close();
  expect([close.mock.calls.length, s.retired.mock.calls.length, s.failed.mock.calls.length]).toEqual([1, 1, 0]);
});

it('captures local evidence before the worker close can erase its group leader', async () => {
  const order: string[] = [];
  const s = setup(async (close) => { order.push('capture'); await close(); order.push('observe absence'); return ok(undefined); });
  const worker = s.bound.wrap({ ...quietWorker(), close: () => { order.push('worker close'); return Promise.resolve(); } });
  await worker.close();
  expect(order).toEqual(['capture', 'worker close', 'observe absence']);
  expect(s.retired).toHaveBeenCalledTimes(1);
});
