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

describe('a waiting line and the turns Briefy starts by itself', () => {
  /** A lane, what a test holds it with, and the turns it ran, by name and in order. */
  const busyLane = () => {
    const ran: string[] = [];
    const turn = (name: string) => () => { ran.push(name); return Promise.resolve(ok({})); };
    return { lane: createLane(createBus()), ahead: Promise.withResolvers<undefined>(), ran, turn };
  };

  it('runs a line before every turn of Briefy’s own still waiting, and those then in their order', async () => {
    const { lane, ahead, ran, turn } = busyLane();
    const first = lane.byItself(async () => { ran.push('running'); await ahead.promise; return ok({}); });
    const own = ['news 1', 'news 2', 'news 3'].map((name) => lane.byItself(turn(name)));
    const line = lane.line(undefined, turn('why does 4 need me?'), { input: 'why does 4 need me?' });
    const late = lane.byItself(turn('news 4'));
    const second = lane.line(undefined, turn('and 5?'), { input: 'and 5?' });
    ahead.resolve(undefined);
    await Promise.all([first, ...own, line, late, second]);
    expect(ran).toEqual(['running', 'why does 4 need me?', 'and 5?', 'news 1', 'news 2', 'news 3', 'news 4']);
  });

  it('keeps a line behind what the front does between turns: a new conversation asked for first comes first', async () => {
    const { lane, ahead, ran, turn } = busyLane();
    void lane.run(() => ahead.promise);
    void lane.byItself(turn('news'));
    void lane.run(() => { ran.push('clear'); return Promise.resolve(); });
    void lane.line(undefined, turn('line'), { input: 'line' });
    ahead.resolve(undefined);
    await lane.drained();
    expect(ran).toEqual(['clear', 'line', 'news']);
  });

  it('runs a new conversation asked for while a line waits before that line, and behind an act asked for earlier', async () => {
    const { lane, ahead, ran, turn } = busyLane();
    void lane.line(undefined, () => ahead.promise.then(() => ok({})), { input: 'answering' });
    void lane.run(() => { ran.push('restore'); return Promise.resolve(); });
    void lane.line(undefined, turn('waiting'), { input: 'waiting' });
    void lane.run(() => { ran.push('clear'); return Promise.resolve(); }, { ahead: true });
    ahead.resolve(undefined);
    await lane.drained();
    expect(ran).toEqual(['restore', 'clear', 'waiting']);
  });

  it('starts the next turn only once the one before has been heard by its caller', async () => {
    const lane = createLane(createBus());
    const order: string[] = [];
    const heard = async (): Promise<void> => { await lane.byItself(() => { order.push('turn'); return Promise.resolve(ok({})); }); order.push('heard'); };
    await Promise.all([heard(), heard(), heard()]);
    expect(order).toEqual(['turn', 'heard', 'turn', 'heard', 'turn', 'heard']);
  });

  it('goes on after a job that threw', async () => {
    const lane = createLane(createBus());
    const broke = lane.run(() => Promise.reject(new Error('no session')));
    const line = lane.line(undefined, () => Promise.resolve(ok({})), { input: 'hi' });
    await expect(broke).rejects.toThrow('no session');
    expect((await line).ok).toBe(true);
  });
});
