import { invocationStream } from '../harness/invocation-stream.js';
import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { BUDGET } from '../core/budgets.js';
import { freshStore, recording } from '../harness/fixture.js';
import { reservationIdentity } from '../harness/spend-reservation-fixture.js';
import { reserveDayTokens, settleReservation } from '../harness/spend-reservations.js';
import { relayed } from '../harness/task-fixture.js';
import type { Provider, StreamEvent } from '../providers/types.js';
import { rawAdapter } from './raw.js';
import { rawSpawn } from './fixture.js';
import { standInProvider } from '../harness/request-fixture.js';
import type { WorkerInvocation } from './worker-invocation.js';
import type { WorkerEvent } from './adapter.js';

const USAGE = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 };
/** A raw route's worker on a stand-in provider of its vendor, with its leg's claim reserved and its dispatch bound. */
const setup = (route: 'raw-openai' | 'raw-anthropic' = 'raw-openai') => {
  const store = freshStore(), identity = reservationIdentity(store, '1');
  const claim = reserveDayTokens(store, identity, BUDGET.perDayUsd, Date.now());
  if (!claim.ok || claim.value.id === null) throw new Error('fixture reservation refused');
  const task = store.task('1');
  if (!task.ok || task.value === null) throw new Error('fixture task missing');
  const parent = store.ensureWorkRequest({ kind: 'task', id: '1', at: task.value.at }, { repo: '/r', input: task.value.brief });
  if (!parent.ok) throw parent.error;
  const trackedStream: WorkerInvocation['stream'] = (provider, request, options) => {
    const tracked = { ...options, store };
    return invocationStream(provider, request, tracked);
  };
  const binding: WorkerInvocation = { stream: trackedStream, store, start: { ...identity, parent: parent.value, goalId: null, path: 'worker', role: 'builder' }, opened: () => store.beginSpendDispatch(identity), closed: () => store.endSpendDispatch(identity) };
  const stream = vi.fn<Provider['stream']>(() => (async function* (): AsyncGenerator<StreamEvent> {
    yield await Promise.resolve({ type: 'tool_call', call: { id: 'report-1', name: 'report', input: { kind: 'report', summary: 'done', changes: [], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] } } });
    yield { type: 'done', usage: USAGE, finish: 'tool', providerTtftMs: null, usageObservation: { usage: USAGE, completeness: 'complete', terminal: true, coverage: 'single-observed-fetch' } };
  })());
  const provider = standInProvider(stream, route === 'raw-anthropic' ? 'anthropic' : 'openai');
  const worker = rawAdapter({ id: route, model: 'gpt-5', window: 100_000, quota: 'api', open: () => provider }).spawn({ ...rawSpawn({ cwd: '/r', onPermission: () => Promise.resolve('allow') }), workerId: identity.workerId });
  return { store, identity, binding, stream, worker };
};
const consume = async (events: AsyncIterable<WorkerEvent>): Promise<readonly WorkerEvent[]> => {
  const seen: WorkerEvent[] = [];
  for await (const event of events) seen.push(event);
  return seen;
};

describe('raw worker exact invocation accounting', () => {
  it('refuses before the real provider when invocation persistence fails', async () => {
    const fixture = setup();
    try {
      vi.spyOn(fixture.store, 'beginInvocation').mockReturnValue(err(new Error('invocation save failed')));
      const events = await consume(fixture.worker.send('work', undefined, undefined, { invocation: fixture.binding }));
      expect(fixture.stream).toHaveBeenCalledTimes(0);
      expect(events).toEqual([{ type: 'error', message: 'invocation save failed' }]);
      expect(settleReservation(fixture.store, fixture.identity)).toBe(true);
      const usage = fixture.store.usage({ taskId: '1' });
      expect(usage.ok && usage.value).toEqual([]);
    } finally { fixture.store.close(); }
  });

  it('books once before relay and does not append a second usage row', async () => {
    const fixture = setup();
    try {
      const events = await consume(fixture.worker.send('work', undefined, undefined, { invocation: fixture.binding }));
      expect(fixture.stream).toHaveBeenCalledTimes(1);
      const usage = events.filter((event) => event.type === 'usage');
      expect(usage).toHaveLength(1);
      const { bus } = recording();
      await relayed({ store: fixture.store, bus }, '1', usage, { adapter: 'raw-openai', input: 'relay', workerId: fixture.identity.workerId });
      const rows = fixture.store.usage({ taskId: '1' });
      expect(rows.ok && rows.value.length).toBe(1);
      expect(rows.ok && rows.value[0]?.input).toBe(100);
      expect(settleReservation(fixture.store, fixture.identity)).toBe(true);
    } finally { fixture.store.close(); }
  });

  // Its calls were observed under no dispatch, so its claim was never settled and held its task's next leg.
  it('settles a raw-anthropic leg’s claim once, from the usage its call booked under its dispatch', async () => {
    const fixture = setup('raw-anthropic');
    try {
      await consume(fixture.worker.send('work', undefined, undefined, { invocation: fixture.binding }));
      const calls = fixture.store.invocationsForDispatch(fixture.identity.dispatchId), rows = fixture.store.usage({ taskId: '1' });
      expect([calls.ok && calls.value.length, rows.ok && rows.value.map((row) => row.input)]).toEqual([1, [USAGE.input]]);
      expect([settleReservation(fixture.store, fixture.identity), settleReservation(fixture.store, fixture.identity)]).toEqual([true, false]);
      expect(fixture.store.spendReservations()).toEqual(ok([]));
    } finally { fixture.store.close(); }
  });
});
