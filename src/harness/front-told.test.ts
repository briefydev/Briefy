// What a chat is told of the news, and when it counts as told: beside the answer to its own next call, once a thread,
// never where that answer did not go back, and never what the call itself did.
import { describe, expect, it } from 'vitest';
import { withinStop } from '../core/abort.js';
import { createBus, type EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { offlineCandidate } from '../providers/offline.js';
import type { Launch, ToolAnswer } from '../providers/types.js';
import { createTold } from './front-told.js';
import { createWake } from './front-wake.js';
import { noTasks } from './fixture.js';
import { mergeTask } from './results.js';
import { answering, readyTask } from './task-fixture.js';

const landed = (): Promise<void> => new Promise((done) => { setImmediate(() => { setImmediate(done); }); });

/** The news as the front keeps it, on a bus, with a chat whose thread a test can change. */
const chat = (bus: EventBus = createBus()) => {
  let thread = offlineCandidate().open(), on: Launch = 'sandbox';
  const yours = {}, told = createTold((launch) => (launch === 'yours' ? yours : thread), () => on, (id) => `${id} in brief`);
  createWake({ bus, by: told.by, push: (_input, routine, _news, each) => { for (const { line, about, by } of each) told.lands({ lines: line.split('\n'), routine, about, by }); return Promise.resolve(); } });
  return {
    bus, told,
    fails: async (taskId: string): Promise<void> => { bus.emit({ type: 'task.failed', taskId, message: 'verifier: red' }); await landed(); },
    call: (work: (callId: string) => Promise<Result<unknown, string>> = () => Promise.resolve(ok('found')), id = 'c1'): Promise<ToolAnswer> => told.through({ call: (callId) => work(callId) }).call(id, 'act', {}),
    sits: (launch: Launch): void => { on = launch; },
    moves: (): void => { thread = offlineCandidate().open(); },
  };
};
/** A `/kill all` by the chat's own call: each stop said on the bus, and answered `answer`. */
const killAll = (c: ReturnType<typeof chat>, ids: readonly string[], answer: Result<string, string>) => (callId: string): Promise<Result<string, string>> => {
  const tasks = { ...noTasks, kill: (taskId: string): Result<string, string> => { c.bus.emit({ type: 'task.failed', taskId, message: 'killed by you with /kill' }); return answer; } };
  const via = c.told.doing({ bus: c.bus, tasks }, callId, '/kill all');
  return Promise.resolve(ids.map((id) => via.tasks.kill(id)).at(-1) ?? answer);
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

describe('a chat of two sessions', () => {
  it('tells each of them the news once, whichever heard it first', async () => {
    const c = chat(), boxed = c.told.turn(live(), { bare: false });
    await c.fails('7');
    expect(heard(await c.call())).toEqual(['7']);
    boxed.ended({ ok: true });
    c.sits('yours');
    const own = c.told.turn(live(), { bare: false });
    expect(own.opening).toHaveLength(1);
    own.ended({ ok: true });
    expect([c.told.unheard('sandbox'), c.told.unheard('yours')]).toEqual([[], []]);
  });

  it('tells a turn about some work of that work alone, as it begins and beside its calls', async () => {
    const c = chat();
    c.sits('yours');
    await c.fails('5');
    await c.fails('6');
    const turn = c.told.turn(live(), { bare: false, of: (id) => id === '5' || id === '7' });
    expect(turn.opening).toEqual([expect.stringContaining('task #5 failed')]);
    await c.fails('8');
    expect(heard(await c.call())).toEqual([]);
    await c.fails('7');
    expect(heard(await c.call())).toEqual(['7']);
    turn.ended({ ok: true });
    expect(c.told.unheard('yours').map((n) => n.about?.[0]?.taskId)).toEqual(['6', '8']);
  });

  it('is told of other work in brief, once for each piece, and in full of its own and of what names no work', () => {
    const c = chat(), mine = (id: string): boolean => id === '5';
    c.sits('yours');
    c.told.lands({ lines: ['task #6 done', 'review of #6'], routine: true, about: [{ taskId: '6' }, { taskId: '6' }] });
    c.told.lands({ lines: ['task #5 done'], routine: true, about: [{ taskId: '5' }] });
    c.told.lands({ lines: ['a race is over'], routine: false, about: [{}] });
    c.told.lands({ lines: ['goal g2 done'], routine: true, about: [{ goalId: 'g2' }] });
    const own = c.told.turn(live(), { bare: false, whole: mine });
    expect(own.opening).toEqual(['6 in brief', 'task #5 done', 'a race is over', 'g2 in brief']);
    own.ended({ ok: true });
    expect(c.told.unheard('yours')).toEqual([]);
    c.sits('sandbox');
    expect(c.told.turn(live(), { bare: false }).opening).toEqual(['task #6 done', 'review of #6', 'task #5 done', 'a race is over', 'goal g2 done']);
  });

  it('is told of other work in brief beside its calls too', async () => {
    const c = chat();
    c.sits('yours');
    c.told.turn(live(), { bare: false, whole: () => false });
    await c.fails('7');
    expect((await c.call()).news?.()).toMatch(/event: 7 in brief$/u);
  });

  it('counts a session as answered on after a turn of the model that went well, and no other', () => {
    const c = chat(), took = (how: { readonly bare?: true; readonly ok: boolean }): boolean => { c.told.turn(live(), { bare: how.bare === true }).ended(how); return c.told.answered('yours'); };
    expect([took({ ok: true }), c.told.answered('sandbox')]).toEqual([false, true]);
    c.sits('yours');
    expect([took({ ok: false }), took({ bare: true, ok: true }), took({ ok: true })]).toEqual([false, false, true]);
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
    const kill = (answer: Result<string, string>): ((callId: string) => Promise<Result<string, string>>) => killAll(c, ['5'], answer);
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

// Past the six lines kept, what gave way unheard stays named: every piece of work once, on one line, and what named none
// counted. What the seated session already heard gives way first, and needs no line.
describe('the news that gives way before a turn reads it', () => {
  const GAVE = 'news that gave way: ';
  const idOf = (line: string): string => /#(\d+)/u.exec(line)?.[1] ?? '';
  const lands = (c: ReturnType<typeof chat>, ids: readonly string[], o: { readonly routine: boolean } = { routine: false }): void => {
    for (const id of ids) c.told.lands({ lines: [`task #${id} ${o.routine ? 'done' : 'held'}`], routine: o.routine, about: id === '' ? [] : [{ taskId: id }] });
  };
  const opened = (c: ReturnType<typeof chat>): readonly string[] => c.told.turn(live(), { bare: false }).opening;

  it('names all forty failures of a burst: the newest six whole, and every other one once', async () => {
    const c = chat();
    for (let k = 1; k <= 40; k += 1) await c.fails(String(k));
    const opening = opened(c);
    expect(opening[0]).toBe(`${GAVE}${Array.from({ length: 34 }, (_, k) => `#${String(k + 1)}`).join(', ')} · /report <id> has each`);
    expect(opening.slice(1).map(idOf)).toEqual(['35', '36', '37', '38', '39', '40']);
  });

  it('gives a routine line way before a failure, and names the one that went', () => {
    const c = chat();
    lands(c, ['1']);
    lands(c, ['2', '3', '4', '5', '6', '7'], { routine: true });
    expect(opened(c)).toEqual([`${GAVE}#2 · /report <id> has each`, 'task #1 held', 'task #3 done', 'task #4 done', 'task #5 done', 'task #6 done', 'task #7 done']);
  });

  it('is told once: after a turn hears it, the next line names only what gave way since', () => {
    const c = chat();
    lands(c, ['1', '2', '3', '4', '5', '6', '7']);
    c.told.turn(live(), { bare: false }).ended({ ok: true });
    expect(opened(c)).toEqual([]);
    lands(c, ['8']);
    expect(opened(c)).toEqual(['task #8 held']);
    lands(c, ['9', '10', '11', '12', '13', '14']);
    expect(opened(c)[0]).toBe(`${GAVE}#8 · /report <id> has each`);
  });

  it('names nothing the chat’s own answered call did', async () => {
    const c = chat();
    c.told.turn(live(), { bare: false });
    await c.call(killAll(c, ['1', '2', '3', '4', '5', '6', '7'], ok('stopped')));
    await landed();
    expect(c.told.unheard()).toEqual([]);
  });

  it('counts a line that names no work', () => {
    const c = chat();
    lands(c, ['', '2', '3', '4', '5', '6', '7']);
    expect(opened(c)[0]).toBe(`${GAVE}1 line naming no work`);
  });
});
