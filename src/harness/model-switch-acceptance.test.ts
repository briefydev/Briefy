import { expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { capabilityNamed } from '../evals/kit.js';
import { taskIn, type TaskPatch } from '../memory/store.js';
import { EMPTY_USAGE } from '../providers/types.js';
import { emptyTree, reduceTree } from '../ui/tree.js';
import type { WorkerEvent } from '../workers/adapter.js';
import { unjailed } from '../workers/jail.js';
import type { Leased } from '../workers/pool.js';
import { freshStore, recording } from './fixture.js';
import { leg } from './legs.js';
import { relayUsage } from './legs-usage.js';
import { legProgress } from './task-fixture.js';
import { createSwitcher } from './task-switch.js';
import type { Alert } from './watch.js';

const BEFORE = 'gpt-6.1-sol', AFTER = 'gpt-6-astra';
const reading = (type: 'usage' | 'context', model: string | null, contextTokens = 1): Extract<WorkerEvent, { type: 'usage' | 'context' }> =>
  type === 'context' ? { type, model, contextTokens } : { type, model, contextTokens, window: null, costUsd: 0, usage: EMPTY_USAGE };

// The unnamed builder must first learn its model, then keep a live assignment while old calls finish.
// Both relay paths protect the comparisons the review's mutations escaped; the last completion is the known red.
it.each(['usage', 'context'] as const)('legs-usage.ts:33,37 / watch.ts:108: learns an unnamed builder from %s and alerts after one old-model completion', async (type) => {
  const store = freshStore();
  const { bus } = recording();
  const env = { store, bus }, patches: TaskPatch[] = [], alerts: Alert[] = [];
  let tree = emptyTree(), calls = 0;
  bus.subscribe((event) => { tree = reduceTree(tree, event); });
  const lease: Leased = {
    adapter: 'codex-native', model: null, taskId: '7', mode: 'investigate', port: 0, warm: false,
    jail: unjailed(), worktree: { repo: '/r', path: '/r', branch: 'investigate/model-learning', base: '' },
    worker: {
      id: 'builder-7',
      capability: capabilityNamed('codex-native', 'plan', [BEFORE, AFTER]),
      retarget: (model) => Promise.resolve(ok(model)),
      close: () => Promise.resolve(), interrupt: () => Promise.resolve(),
      async *send(): AsyncGenerator<WorkerEvent> {
        calls += 1;
        if (calls === 2) {
          const moved = await switcher.switch('7', { adapter: 'codex-native', model: AFTER });
          if (!moved.ok) throw new Error(moved.error);
          // A context update is not a completed call and cannot spend the preceding call's allowance.
          yield reading('context', BEFORE);
        }
        yield await Promise.resolve(reading('usage', BEFORE));
      },
    },
  };
  const switcher = createSwitcher({
    bus, store, active: new Map([['7', lease]]), told: new Map(), switches: new Map(),
    interrupt: () => ok('interrupted'), blocked: () => null,
    board: (id, patch) => { store.updateTask(id, patch); },
  });
  try {
    store.ensureTask('7', 'learn the builder model before switching', 'investigate');
    store.updateTask('7', { workerId: 'builder-7', adapter: lease.adapter, state: 'running', model: '' });
    store.onRow((_id, _row, patch) => { patches.push(patch); });
    const p = switcher.held(legProgress('7', lease));

    relayUsage(env, p, reading(type, null, 23));
    expect(taskIn(store, '7'), 'legs-usage.ts:37: unknown usage still updates the gauge').toMatchObject({ model: '', contextTokens: 23 });
    expect(patches.at(-1), 'legs-usage.ts:37: a null fallback must not write a model assignment').not.toHaveProperty('model');
    relayUsage(env, p, reading(type, BEFORE, 47));
    expect(taskIn(store, '7'), 'legs-usage.ts:33,37: the held unnamed builder learns the served model').toMatchObject({ workerId: 'builder-7', model: BEFORE, contextTokens: 47 });
    expect(tree.workers['builder-7']?.model, 'the live row learns the same builder model').toBe(BEFORE);

    const run = () => leg(env, p, { input: 'continue', onAlert: (alert) => { alerts.push(alert); } });
    expect((await run()).error).toBeNull();
    expect(alerts, 'the builder starts on its learned model').toEqual([]);
    expect((await run()).error).toBeNull();
    expect(alerts, 'watch.ts:108: the preceding call may finish on the old model once').toEqual([]);
    expect(taskIn(store, '7')?.model, 'late usage keeps the saved switch').toBe(AFTER);
    expect(tree.workers['builder-7']?.model, 'late usage keeps the live row on the saved switch').toBe(AFTER);
    expect((await run()).error).toBeNull();
    expect(alerts, 'watch.ts:108: the next old-model completion must alert without waiting for the requested model').toEqual([
      { kind: 'model-mismatch', detail: 'served gpt-6.1-sol, task started on gpt-6-astra' },
    ]);
    const billed = store.usage({ taskId: '7' });
    expect(billed.ok && billed.value.slice(-3).map((row) => row.model), 'the ledger keeps each call on the model that served it').toEqual([BEFORE, BEFORE, BEFORE]);
  } finally {
    store.close();
  }
});
