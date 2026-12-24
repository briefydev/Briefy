// What a chat is told of the news, and when it counts as told: beside the answer to its own next call, once a thread,
// never where that answer did not go back, and never what the call itself did.
import { describe, expect, it } from 'vitest';
import { withinStop } from '../core/abort.js';
import { createBus, type EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { offlineCandidate } from '../providers/offline.js';
import type { ToolAnswer } from '../providers/types.js';
import { createTold } from './front-told.js';
import { createWake } from './front-wake.js';
import { noTasks } from './fixture.js';
import { mergeTask } from './results.js';
import { answering, readyTask } from './task-fixture.js';

const landed = (): Promise<void> => new Promise((done) => { setImmediate(() => { setImmediate(done); }); });

/** The news as the front keeps it, on a bus, with a chat whose thread a test can change. */
const chat = (bus: EventBus = createBus()) => {
  let thread = offlineCandidate().open();
  const told = createTold(() => thread);
  createWake({ bus, by: told.by, push: (input, routine, _news, by) => { told.lands({ lines: input.slice('event: '.length).split('\n'), routine, by }); return Promise.resolve(); } });
  return {
    bus, told,
    fails: async (taskId: string): Promise<void> => { bus.emit({ type: 'task.failed', taskId, message: 'verifier: red' }); await landed(); },
    call: (work: (callId: string) => Promise<Result<unknown, string>> = () => Promise.resolve(ok('found')), id = 'c1'): Promise<ToolAnswer> => told.through({ call: (callId) => work(callId) }).call(id, 'act', {}),
    moves: (): void => { thread = offlineCandidate().open(); },
  };
};
const heard = (r: ToolAnswer): readonly string[] => [...(r.news?.() ?? '').matchAll(/#(\d+) (?:failed|merged)/gu)].map((m) => m[1] ?? '');
const live = (): AbortSignal => new AbortController().signal;

describe('the news beside a call’s answer', () => {
  it('is said once, to one of two calls at once, as Briefy’s own, and not in the next turn', async () => {
    const c = chat(), turn = c.told.turn(live(), { bare: false });
    await c.fails('7');
    const both = await Promise.all([c.call(undefined, 'a'), c.call(undefined, 'b')]);
    expect(both.map((r) => r.ok && r.value)).toEqual(['found', 'found']);
    const said = both.map((r) => r.news?.());
    expect(said).toEqual([expect.stringMatching(/^\[From Briefy itself.*nothing the user said\]\nevent: task #7 failed/u), undefined]);
    turn.ended({ ok: true });
    expect(c.told.turn(live(), { bare: false }).opening).toEqual([]);
  });

  it('leaves out what the turn’s own message told it', async () => {
    const c = chat();
    await c.fails('6');
    const turn = c.told.turn(live(), { bare: false });
    expect(turn.opening).toHaveLength(1);
    await c.fails('7');
    expect(heard(await c.call())).toEqual(['7']);
  });

  it('is kept by a call that fails, one that is cancelled, and one whose turn ends first', async () => {
    const c = chat(), stop = new AbortController(), turn = c.told.turn(live(), { bare: false });
    await c.fails('7');
    expect(heard(await c.call(() => Promise.resolve(err('no'))))).toEqual([]);
    expect(heard(await withinStop(stop.signal, () => c.call(() => { stop.abort(); return Promise.resolve(ok('late')); })))).toEqual([]);
    // Answered, and cancelled before the answer was handed back.
    const cut = new AbortController(), ready = await withinStop(cut.signal, () => c.call());
    cut.abort();
    expect(heard(ready)).toEqual([]);
    const late = await c.call();
    turn.ended({ ok: false });
    expect(heard(late)).toEqual([]);
    expect(c.told.unheard()).toHaveLength(1);
  });

  it('is said again after a turn that broke off before the model went on, and not after one that went on', async () => {
    const c = chat(), first = c.told.turn(live(), { bare: false });
    await c.fails('7');
    expect(heard(await c.call())).toEqual(['7']);
    first.ended({ ok: false });
    const next = c.told.turn(live(), { bare: false });
    expect(next.opening).toHaveLength(1);
    next.ended({ ok: true });
    const last = c.told.turn(live(), { bare: false });
    await c.fails('8');
    expect(heard(await c.call())).toEqual(['8']);
    last.wentOn();
    last.ended({ ok: false });
    expect(c.told.unheard()).toEqual([]);
    c.moves();
    expect(c.told.unheard()).toHaveLength(2);
  });
});

describe('what a call of the chat’s own did', () => {
  it('is no news to it once its merge landed, while other work’s news is', async () => {
    const r = await readyTask(), { asker, bus } = answering('y'), c = chat(bus), turn = c.told.turn(live(), { bare: false });
    const merge = (callId: string): Promise<Result<string, string>> => {
      const via = c.told.doing({ bus, tasks: noTasks }, callId, `/merge ${r.id}`);
      // What hears of the merge and speaks of other work on the way speaks for itself.
      const off = bus.subscribe((e) => { if (e.type === 'task.merged') bus.emit({ type: 'task.failed', taskId: '99', message: 'verifier: red' }); });
      return mergeTask({ store: r.store, bus: via.bus, asker }, r.repo, r.id, { auto: false }).finally(off);
    };
    const merged = await c.call(merge);
    expect(merged.ok).toBe(true);
    await landed();
    expect(heard(await c.call())).toEqual(['99']);
    turn.ended({ ok: true });
    expect(c.told.unheard()).toEqual([]);
  });

  it('is no news where the call stopped the work, and is where the call failed or somebody else did it', async () => {
    const c = chat();
    c.told.turn(live(), { bare: false });
    const kill = (answer: Result<string, string>) => (callId: string): Promise<Result<string, string>> => {
      const tasks = { ...noTasks, kill: (taskId: string): Result<string, string> => { c.bus.emit({ type: 'task.failed', taskId, message: 'killed by you with /kill' }); return answer; } };
      return Promise.resolve(c.told.doing({ bus: c.bus, tasks }, callId, '/kill all').tasks.kill('5'));
    };
    await c.call(kill(ok('stopped')));
    await landed();
    expect(c.told.unheard()).toEqual([]);
    await c.call(kill(err('not saved')));
    await landed();
    expect(c.told.unheard()).toHaveLength(1);
    // The same work, ended by another part while the chat only read of it.
    await c.call((callId) => { c.told.doing({ bus: c.bus, tasks: noTasks }, callId, '/report 6'); c.bus.emit({ type: 'task.failed', taskId: '6', message: 'verifier: red' }); return Promise.resolve(ok('its report')); });
    await landed();
    expect(c.told.unheard()).toHaveLength(2);
  });
});
