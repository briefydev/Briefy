// What taints a task while the chat model is still being asked which variables hold secrets.
import { describe, expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { err } from '../core/result.js';
import { seedStore } from '../memory/fixture.js';
import { inQuestion, namesAnswered } from '../workers/kept-out.js';
import { namesBeingAsked, SETTING, TOKEN } from '../workers/kept-out-fixture.js';
import { createTaint } from './taint.js';

const command = (line: string): { readonly input: unknown; readonly what: string } => ({ input: { command: line }, what: 'Bash' });
const there = (): boolean => true;

describe('a task’s taint', () => {
  it('is known at once where no variable in question was read, whatever is being asked', async () => {
    await namesBeingAsked('openai-api:plain');
    const taint = createTaint();
    taint.read('1', command('cat .env'), there);
    expect([taint.of('1'), taint.of('2')]).toEqual(['.env', null]);
  });

  it('is settled once the answer comes though nobody asks for it, and holds no call after', async () => {
    const { answer } = await namesBeingAsked('openai-api:unasked'), taint = createTaint();
    taint.read('1', command(`echo $${SETTING}`), there);
    taint.read('2', command(`echo $${TOKEN}`), there);
    expect(taint.of('1')).toBeInstanceOf(Promise);
    answer();
    await namesAnswered();
    // Told at once, so no call is left waiting.
    expect([taint.of('1'), taint.of('2')]).toEqual([null, TOKEN]);
  });

  it('counts what a call named where the wait is cut short, and keeps none of it', async () => {
    const { answer } = await namesBeingAsked('openai-api:cut'), taint = createTaint(), stop = new AbortController();
    taint.read('1', command(`echo $${SETTING}`), there);
    const cut = taint.of('1', stop.signal);
    stop.abort();
    expect([await cut, inQuestion(SETTING)]).toEqual([SETTING, true]);
    answer();
    expect(await taint.of('1')).toBeNull();
  });

  it('tells who watches of a first read, and of one in question once it is raised and once it is settled', async () => {
    const { answer } = await namesBeingAsked('openai-api:watched'), taint = createTaint(), told: unknown[] = [];
    const unwatch = taint.watch((taskId) => { const read = taint.of(taskId); told.push([taskId, read instanceof Promise ? 'in question' : read]); });
    taint.read('1', command('cat .env'), there);
    taint.read('1', command('cat .env'), there);
    taint.read('2', command(`echo $${SETTING}`), there);
    expect(told).toEqual([['1', '.env'], ['2', 'in question']]);
    answer();
    await taint.of('2');
    expect(told.slice(2)).toEqual([['2', null]]);
    unwatch();
    taint.note('3', 'TOKEN');
    expect(told).toHaveLength(3);
  });

  it('reads back what the task did before this process, over many pages, once', async () => {
    const store = seedStore([]), bus = createBus((e) => store.nextSeq(e));
    const calls = (taskId: string, n: number): void => { for (let i = 0; i < n; i += 1) bus.emit({ type: 'worker.tool', taskId, workerId: 'w-1', name: 'Bash', input: { command: `echo ${String(i)}` }, parent: null, id: '' }); };
    bus.emit({ type: 'worker.result', taskId: '1', workerId: 'w-1', id: 'c', tail: '', ok: true, lines: [], secret: '.env' });
    calls('1', 450);
    calls('2', 450);
    calls('3', 3);
    const read = vi.spyOn(store, 'events'), taint = createTaint({ store, there: () => there });
    expect([taint.state('1'), taint.state('3')]).toEqual(['unknown', 'unknown']);
    expect([taint.of('3'), taint.state('3')]).toEqual([null, 'clear']);
    expect([await taint.of('1'), await taint.of('2'), taint.state('1'), taint.state('2')]).toEqual(['.env', null, 'read', 'clear']);
    const reads = read.mock.calls.length;
    expect([taint.of('1'), taint.of('2'), read.mock.calls.length]).toEqual(['.env', null, reads]);
  });

  it('leaves what is called from then on to those who judge it as it is made', () => {
    const store = seedStore([]), bus = createBus((e) => store.nextSeq(e)), taint = createTaint({ store, there: () => there });
    bus.emit({ type: 'worker.tool', taskId: '1', workerId: 'w-1', name: 'Bash', input: { command: 'cat .env' }, parent: null, id: '' });
    expect([taint.of('1'), taint.state('1')]).toEqual([null, 'clear']);
    const next = createTaint({ store, there: () => there });
    expect([next.of('1'), next.state('1')]).toEqual(['.env', 'read']);
  });

  it('does not call a task clear whose log cannot be read', () => {
    const store = seedStore([]);
    vi.spyOn(store, 'events').mockReturnValue(err(new Error('disk I/O error')));
    const taint = createTaint({ store, there: () => there });
    expect([taint.recall('1'), taint.state('1')]).toEqual([undefined, 'unknown']);
  });
});
