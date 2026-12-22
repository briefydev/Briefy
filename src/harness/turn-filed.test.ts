// Which of a line's tasks a wait is on, said at the end of its turn (`turn-filed.ts`).
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import type { TaskPatch } from '../memory/store-tasks.js';
import { bootHarness, filedTask, noTasks } from './fixture.js';
import { createActions } from './front-actions.js';
import { createLane } from './front-lane.js';
import { frontRequestAnswer, frontRequestValue } from './front-request.js';
import { startRace } from './race.js';
import { filingIn } from './turn-filed.js';

const DROPPED: readonly (readonly [string, TaskPatch])[] = [
  ['dropped', { state: 'dropped' }], ['dismissed', { state: 'failed', dismissedAt: 1 }], ['stopped', { state: 'running', stopReason: 'stopped with /kill' }], ['paused', { state: 'paused' }],
];

describe('the tasks a line is waited on for', () => {
  it('are each it set going, once, where there are several', () => {
    const h = bootHarness();
    const [a, b] = [filedTask(h, 'one'), filedTask(h, 'two')];
    expect(filingIn(h.store)([a, b, a])).toEqual({ filed: [a, b, a], tasks: [a, b] });
    expect(filingIn(h.store)([a])).toEqual({ filed: [a] });
    h.store.close();
  });

  it('leave a race’s attempts to the last, as one piece of work', async () => {
    const h = bootHarness();
    const filed: string[] = [];
    h.bus.subscribe((e) => { if (e.type === 'task.created') filed.push(e.taskId); });
    await startRace({ store: h.store, bus: h.bus, tasks: { ...noTasks, adapters: () => ['codex', 'raw-openai'], pin: () => ok(''), start: () => undefined }, ask: () => Promise.resolve('race') }, 'add a dark mode toggle');
    expect(filed).toHaveLength(2);
    expect(filingIn(h.store)(filed)).toEqual({ filed });
    h.store.close();
  });

  it.each(DROPPED)('leave out one the turn itself left %s — never the last, waited on as ever', (_how, patch) => {
    const h = bootHarness();
    const [a, b, c] = [filedTask(h, 'one', patch), filedTask(h, 'two'), filedTask(h, 'three')];
    expect(filingIn(h.store)([a, b])).toEqual({ filed: [a, b] });
    expect(filingIn(h.store)([b, a])).toEqual({ filed: [b, a], tasks: [b, a] });
    expect(filingIn(h.store)([a, b, c])).toEqual({ filed: [a, b, c], tasks: [b, c] });
    h.store.close();
  });

  it('are said by the conversation’s lane and the actions’ own, and kept with a named line’s answer', async () => {
    const h = bootHarness();
    const bus = createBus();
    const ids = [filedTask(h, 'one'), filedTask(h, 'two')];
    const file = (): void => { for (const taskId of ids) bus.emit({ type: 'task.created', taskId, brief: 'b', compiled: null }); };
    const filing = filingIn(h.store);
    const lane = createLane(bus, filing);
    const turn = await lane.line(undefined, () => { lane.own()(file); return Promise.resolve(ok({})); });
    const act = await createActions(bus, filing).line([], undefined, (own) => { own(file); return Promise.resolve(ok({})); });
    expect([turn, act]).toEqual([ok({ filed: ids, tasks: ids }), ok({ filed: ids, tasks: ids })]);
    const value = frontRequestValue({ text: 'both', filed: ids, tasks: ids, finish: 'stop', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, messages: [], ttftMs: 1, totalMs: 2 });
    expect(frontRequestAnswer(JSON.parse(JSON.stringify(value)), { cut: false })).toMatchObject(ok({ filed: ids, tasks: ids }));
    h.store.close();
  });
});
