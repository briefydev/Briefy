// What a line names (row 41, `front-lane.ts own`): what its own turn set going, and nothing the daemon set going while
// the turn ran — the turn-queue test drives the same through the daemon's own table and a board drag.
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { createLane } from './front-lane.js';

const created = (taskId: string) => ({ type: 'task.created', taskId, brief: 'write a note', compiled: null }) as const;

describe('the tasks a line names (row 41)', () => {
  it('names a filing or a resume made under the turn’s own hands, never one said beside them', async () => {
    const bus = createBus();
    const lane = createLane(bus);
    const r = await lane.line(undefined, () => {
      const own = lane.own();
      own(() => bus.emit(created('1')));
      bus.emit(created('2'));
      own(() => bus.emit({ type: 'task.resumed', taskId: '3' }));
      bus.emit({ type: 'task.resumed', taskId: '4' });
      return Promise.resolve(ok({}));
    });
    expect(r.ok && r.value.filed).toEqual(['1', '3']);
  });

  it('names nothing for an act a turn took and left running past its end: not under the next line, nor its own', async () => {
    const bus = createBus();
    const lane = createLane(bus);
    const first = await lane.line(undefined, () => Promise.resolve(ok({ late: lane.own() })));
    if (!first.ok) throw new Error(first.error);
    const r = await lane.line(undefined, () => {
      first.value.late(() => bus.emit(created('5')));
      return Promise.resolve(ok({}));
    });
    expect([first.value.filed, r.ok && r.value.filed]).toEqual([[], []]);
  });

  it('runs a line whose sender went away while it waited, so nothing typed vanishes', async () => {
    const bus = createBus();
    const lane = createLane(bus);
    const ahead = Promise.withResolvers<undefined>();
    const first = lane.line(undefined, async () => { await ahead.promise; return ok({}); });
    let ran = 0;
    const queued = lane.line({ aborted: false }, () => { ran += 1; return Promise.resolve(ok({})); }, { input: 'and add tests' });
    const gone = lane.line({ aborted: true }, () => { ran += 1; return Promise.resolve(ok({})); }, { input: 'also the docs' });
    expect(lane.waiting().map((l) => l.input)).toEqual(['and add tests', 'also the docs']);
    ahead.resolve(undefined);
    expect((await Promise.all([first, queued, gone])).map((r) => r.ok)).toEqual([true, true, true]);
    expect([ran, lane.waiting()]).toEqual([2, []]);
  });
});
