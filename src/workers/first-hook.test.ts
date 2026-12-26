// What reaches a session's CLI before Briefy's hook was heard from it: nothing the user gave the session.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { channel } from '../core/channel.js';
import { capabilityNamed } from '../evals/kit.js';
import type { RoomNews, RoomSpawn, SpawnOptions } from './adapter.js';
import { existsSync } from 'node:fs';
import { CLOSED, heardElsewhere, heardFirst, Unheard, UNHEARD } from './first-hook.js';
import { rawSpawn } from './fixture.js';
import { OWN } from './own-fixture.js';
import type { SlowStart } from './own-start.js';

const WAIT_MS = 20_000;
const started = (first?: string, hears = heardFirst, slow?: () => Promise<SlowStart | null>) => {
  const programs: { readonly options: SpawnOptions; readonly room: RoomSpawn }[] = [], closed: number[] = [], news: RoomNews[] = [], failed: unknown[] = [], shown: string[] = [], closes = new AbortController();
  const options = rawSpawn({ cwd: '/w', onPermission: () => Promise.resolve('deny') });
  const worker = hears({
    door: { open: (given, room) => { const n = programs.push({ options: given, room }) - 1; return { id: String(n), capability: capabilityNamed('copilot', 'plan'), send: () => channel(), interrupt: () => Promise.resolve(), close: () => { closed.push(n); return Promise.resolve(); } }; } },
    waitMs: WAIT_MS, ...(slow === undefined ? {} : { slow }), options, at: { closes: closes.signal, shows: ({ id }) => { shown.push(id); } },
  }, { session: 's', resume: true, cli: { file: '/cli', version: '', note: '' }, token: null, own: OWN, told: (each) => { news.push(each); return undefined; }, ...(first === undefined ? {} : { first }) });
  void worker.catch((e: unknown) => { failed.push(e instanceof Unheard ? { ran: e.ran, gave: e.gave, where: e.where, ...(e.message === UNHEARD ? {} : { why: e.message }) } : e instanceof Error ? e.message : e); });
  return { programs, closed, news, failed, worker, shown, closes };
};
const settled = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
const EXIT: RoomNews = { kind: 'exit', code: 1, said: 'it crashed' };

afterEach(() => { vi.useRealTimers(); });
beforeEach(() => { vi.useFakeTimers(); });

describe('a session whose CLI tells its start', () => {
  it('has its program once the hook was heard, and not before', async () => {
    const { programs, worker, closed } = started(), given = vi.fn();
    void worker.then(given);
    await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
    expect(given).not.toHaveBeenCalled();
    programs[0]?.options.hooked?.();
    expect([(await worker).id, programs.length, closed]).toEqual(['0', 1, []]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('asks for the sandbox where none was heard in its time, its program closed once and its end no news', async () => {
    const { programs, news, closed, failed } = started();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await programs[0]?.room.told(EXIT);
    expect([failed, programs.length, closed, news]).toEqual([[{ ran: true, gave: false, where: 'checkout' }], 1, [0], []]);
    expect(new Unheard(true, false).message).toBe(UNHEARD);
  });

  it('is closed by a close while its hook is waited for, with no sandbox asked for and no timer left', async () => {
    const { programs, closed, failed, closes, shown } = started();
    closes.abort();
    await settled();
    expect([failed, programs.length, closed, shown, vi.getTimerCount()]).toEqual([[CLOSED], 1, [0], ['0'], 0]);
  });

  it('keeps a program that ended by itself first, whose end is the session’s', async () => {
    const { programs, news, worker, closed } = started();
    await programs[0]?.room.told(EXIT);
    expect([(await worker).id, news, closed]).toEqual(['0', [EXIT], []]);
  });
});

describe('a start that takes longer for work of the CLI’s own', () => {
  const SLOW: SlowStart = { waitMs: WAIT_MS * 3, said: 'it installs', cut: 'it was cut off' };

  it.each([['is still to do, which is why the session has the sandbox', SLOW, { why: SLOW.cut }], ['is done, where the hook alone was not heard', null, {}]] as const)('has its own limit, at which that work %s', async (_what, then, why) => {
    const slow = vi.fn<() => Promise<SlowStart | null>>().mockResolvedValueOnce(SLOW).mockResolvedValueOnce(then), { programs, closed, failed } = started(undefined, heardFirst, slow);
    await vi.advanceTimersByTimeAsync(SLOW.waitMs - 1);
    expect([programs.length, closed, failed]).toEqual([1, [], []]);
    await vi.advanceTimersByTimeAsync(1);
    expect([programs.length, closed, failed]).toEqual([1, [0], [{ ran: true, gave: false, where: 'checkout', ...why }]]);
  });

  it('has the usual limit again for the program with the first words, once that work is done', async () => {
    const slow = vi.fn<() => Promise<SlowStart | null>>().mockResolvedValueOnce(SLOW).mockResolvedValue(null), { programs, closed, failed } = started('fix it', heardFirst, slow);
    await vi.advanceTimersByTimeAsync(SLOW.waitMs - 1);
    programs[0]?.options.hooked?.();
    await settled();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect([programs.length, closed, failed]).toEqual([2, [0, 1], [{ ran: true, gave: true, where: 'checkout' }]]);
  });

  it('starts no program where the session was closed meanwhile', async () => {
    const asked = Promise.withResolvers<SlowStart | null>(), { programs, failed, closes } = started(undefined, heardFirst, () => asked.promise);
    closes.abort();
    asked.resolve(SLOW);
    await settled();
    expect([programs, failed, vi.getTimerCount()]).toEqual([[], [CLOSED], 0]);
  });
});

describe('words a session starts on', () => {
  it('are in the command line of its second program alone, once the hook was heard from one without them', async () => {
    const { programs, closed, worker, news } = started('fix it');
    expect(programs.map(({ room }) => [room.first, room.resume, room.session === 's'])).toEqual([[undefined, false, false]]);
    await programs[0]?.room.told({ kind: 'session', id: 'another' });
    programs[0]?.options.hooked?.();
    await settled();
    expect(programs.map(({ room }) => [room.first, room.resume, room.session === 's'])).toEqual([[undefined, false, false], ['fix it', true, true]]);
    programs[1]?.options.hooked?.();
    expect([(await worker).id, closed, news]).toEqual(['1', [0], []]);
  });

  it('reach no program without a sandbox where the hook was not heard, or the first one ended', async () => {
    const silent = started('fix it'), ended = started('fix it');
    await ended.programs[0]?.room.told(EXIT);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    for (const { programs, closed, failed } of [silent, ended]) expect([programs.map(({ room }) => room.first), closed, failed]).toEqual([[undefined], [0], [{ ran: false, gave: false, where: 'checkout' }]]);
  });

  it('are given to one program where the second is not heard, which is said', async () => {
    const { programs, closed, failed, shown } = started('fix it');
    programs[0]?.options.hooked?.();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect([programs.filter(({ room }) => room.first !== undefined).length, closed, failed, shown]).toEqual([1, [0, 1], [{ ran: true, gave: true, where: 'checkout' }], ['0', '1']]);
  });
});

describe('a session whose CLI runs no hook before its question about trust is answered', () => {
  const inFolder = (first?: string) => {
    const it = started(first, heardElsewhere), begun = (count: number): Promise<unknown> => vi.waitFor(() => { expect(it.programs).toHaveLength(count); });
    return { ...it, begun };
  };

  it('is heard in an empty folder trusted there alone, then runs in its own with its words and no wait', async () => {
    const { programs, closed, worker, begun, news } = inFolder('fix it');
    await begun(1);
    const saw = (): readonly unknown[] => programs.map(({ options, room }) => [options.cwd, room.own?.trusts, room.first, room.proof, room.session === 's']);
    const folder = programs.map(({ options }) => options.cwd).join('');
    expect([existsSync(folder), saw()]).toEqual([true, [[folder, folder, undefined, true, false]]]);
    programs[0]?.options.hooked?.();
    expect((await worker).id).toBe('1');
    expect(saw()[1]).toEqual(['/w', null, 'fix it', undefined, true]);
    expect([closed, existsSync(folder), news, vi.getTimerCount()]).toEqual([[0], false, [], 0]);
  });

  it('has the sandbox where it is not heard there, and runs nowhere else first', async () => {
    const { programs, closed, failed, worker, begun } = inFolder();
    await begun(1);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await worker.catch(() => undefined);
    expect([programs.length, closed, failed, existsSync(programs[0]?.options.cwd ?? '')]).toEqual([1, [0], [{ ran: false, gave: false, where: 'elsewhere' }], false]);
  });

  it('starts nothing in its own folder once it is closed', async () => {
    const { programs, closed, failed, worker, begun, closes } = inFolder();
    await begun(1);
    closes.abort();
    await worker.catch(() => undefined);
    expect([programs.length, closed, failed]).toEqual([1, [0], [CLOSED]]);
  });
});
