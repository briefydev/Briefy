import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { readConfig } from '../core/config.js';
import { createBus } from '../core/events.js';
import { RELAY_METHODS } from '../core/relay.js';
import { err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { activityBody, activityRoute, keepEnded, startActivity } from './relay-activity.js';
import type { FleetCounts } from './fleet-counts.js';
import { spendTicket } from './relay-push.js';
import { tempDir } from '../workers/fixture.js';

const QUIET: FleetCounts = { needsYou: 0, working: 0, ready: 0, rooms: 0, end: true };
const BUSY: FleetCounts = { needsYou: 0, working: 1, ready: 0, rooms: 0, end: false };
const SETTLE = 2000, SPACING = 15_000;

beforeEach(() => { vi.useFakeTimers({ now: 1_800_000_000_000 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const keysOf = (body = '{}'): readonly string[] => {
  const read: unknown = JSON.parse(body);
  return isObject(read) ? Object.keys(read) : [];
};

/** A Mac with one ticket and a gateway that answers `status`. */
const mac = () => {
  const s: { counts: FleetCounts; status: number; tickets: string[]; reads: number; kept: Result<void, string> } = { counts: BUSY, status: 200, tickets: ['t'], reads: 0, kept: ok(undefined) };
  const ended: number[] = [];
  const sent: { readonly url: string; readonly body: string }[] = [], spent: string[] = [], lines: string[] = [];
  vi.stubGlobal('fetch', (url: string, init: { readonly body: string }) => { sent.push({ url, body: init.body }); return Promise.resolve(new Response('said', { status: s.status })); });
  const bus = createBus();
  const activity = startActivity({ bus, ended: (at) => { ended.push(at); return Promise.resolve(s.kept); }, gateway: 'https://g', log: (l) => lines.push(l), tickets: () => Promise.resolve(s.tickets), spend: (t) => { spent.push(t); return Promise.resolve(); }, counts: () => { s.reads += 1; return Promise.resolve(s.counts); } });
  const moved = async (counts: FleetCounts = s.counts, ms = SETTLE): Promise<void> => {
    s.counts = counts;
    bus.emit({ type: 'task.dismissed', taskId: '1' });
    await vi.advanceTimersByTimeAsync(ms);
  };
  return { s, sent, spent, ended, lines, bus, activity, moved, watch: (ms: number) => { activity.watch(ms === 0 ? 0 : Date.now() + ms); } };
};

describe('what is sent', () => {
  it('is exactly the ticket and the counts, at the gateway\'s activity door; end only when nothing shows', async () => {
    const m = mac();
    await m.moved();
    expect(m.sent).toEqual([{ url: 'https://g/activity', body: JSON.stringify({ ticket: 't', needsYou: 0, working: 1, ready: 0, rooms: 0, at: Date.now() }) }]);
    await m.moved(QUIET, SPACING);
    expect(keysOf(m.sent[1]?.body)).toEqual(['ticket', 'needsYou', 'working', 'ready', 'rooms', 'at', 'end']);
    expect(activityBody({ ...BUSY, working: 4000, needsYou: -1 }, 7)).toEqual({ needsYou: 0, working: 999, ready: 0, rooms: 0, at: 7 });
    m.activity.stop();
  });
});

describe('an end', () => {
  it('is said with its push\'s time once the gateway took it, and no other push is', async () => {
    const m = mac();
    await m.moved();
    expect(m.ended).toEqual([]);
    m.s.kept = err('disk full');
    await m.moved(QUIET, SPACING);
    expect(m.ended).toHaveLength(1);
    expect(m.sent[1]?.body).toContain(`"at":${String(m.ended[0])},"end":true`);
    expect(m.lines.join()).toContain('disk full');
    m.activity.stop();
  });

  it.each([402, 410, 500])('refused with %i is not one', async (status) => {
    const m = mac();
    m.s.status = status;
    await m.moved(QUIET);
    expect([m.sent.length, m.ended]).toEqual([1, []]);
    m.activity.stop();
  });
});

describe('when it is sent', () => {
  it('waits out a burst and sends it once; counts that did not change send nothing', async () => {
    const m = mac();
    for (const working of [1, 2, 3]) await m.moved({ ...BUSY, working }, 500);
    expect(m.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(m.sent).toHaveLength(1);
    await m.moved(m.s.counts, SPACING * 2);
    expect(m.sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    m.activity.stop();
  });

  it('keeps fifteen seconds between two, and lets a rise in what needs you through', async () => {
    const m = mac();
    await m.moved();
    await m.moved({ ...BUSY, working: 2 });
    expect(m.sent).toHaveLength(1);
    await m.moved({ ...BUSY, working: 2, needsYou: 1 });
    expect(m.sent).toHaveLength(2);
    await m.moved({ ...BUSY, working: 3 });
    expect(m.sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(SPACING - SETTLE);
    expect(m.sent).toHaveLength(3);
    expect(m.sent[2]?.body).toContain('"working":3');
    m.activity.stop();
  });

  it('sends nothing while a phone watches, and after it only what moved since the app drew it', async () => {
    const m = mac();
    await m.moved();
    m.watch(45_000);
    await m.moved({ ...BUSY, working: 5 });
    expect(m.sent).toHaveLength(1);
    m.watch(0);
    await m.moved();
    expect(m.sent).toHaveLength(1);
    // Back to what was pushed first: the app drew 5 since, so it is news.
    await m.moved(BUSY, SPACING);
    expect(m.sent).toHaveLength(2);
    m.activity.stop();
  });

  it('sends what it has when a watch lapses with no word that it ended', async () => {
    const m = mac();
    await m.moved();
    m.watch(1000);
    await vi.advanceTimersByTimeAsync(SPACING);
    await m.moved();
    m.activity.stop();
    expect(m.sent).toHaveLength(2);
  });

  it('reads no counts with no ticket, or for a worker\'s words, and does nothing once stopped', async () => {
    const m = mac();
    m.s.tickets = [];
    await m.moved();
    m.s.tickets = ['t'];
    m.bus.emit({ type: 'worker.parked', taskId: '1', workerId: 'w' });
    expect(vi.getTimerCount()).toBe(0);
    m.activity.stop();
    await m.moved();
    m.watch(0);
    expect([m.s.reads, m.sent.length]).toEqual([0, 0]);
  });
});

describe('a gateway that refuses', () => {
  it.each([401, 410])('%i spends the ticket, and nothing goes to it after', async (status) => {
    const m = mac();
    m.s.status = status;
    await m.moved();
    await m.moved(QUIET, SPACING);
    expect([m.sent.length, m.spent, m.lines.length]).toEqual([1, ['t'], 1]);
    m.activity.stop();
  });

  it('402 rests the ticket six hours and keeps it', async () => {
    const m = mac();
    m.s.status = 402;
    await m.moved();
    m.s.status = 200;
    await m.moved(QUIET, SPACING);
    expect([m.sent.length, m.spent, m.lines.length]).toEqual([1, [], 1]);
    await vi.advanceTimersByTimeAsync(6 * 3_600_000);
    await m.moved();
    expect(m.sent).toHaveLength(2);
    m.activity.stop();
  });

  it('a failure is said once and not tried again', async () => {
    const m = mac();
    m.s.status = 500;
    await m.moved();
    await m.moved(m.s.counts, SPACING * 4);
    expect([m.sent.length, m.spent, m.lines.length]).toEqual([1, [], 1]);
    m.activity.stop();
  });
});

describe('push.activity from a phone', () => {
  const desk = async () => {
    vi.useRealTimers();
    const path = join(await tempDir(), 'config.json');
    const route = activityRoute(() => () => Promise.resolve(ok('routed')), path);
    const kept = async (): Promise<readonly string[]> => (await readConfig(path)).relay.activityTickets;
    return { path, route, kept, say: (params: unknown) => route('push.activity', {})?.(params) };
  };

  it('keeps its ticket beside the push tickets, drops it on "" or when spent, and passes every other call on', async () => {
    const { path, route, kept, say } = await desk();
    expect(RELAY_METHODS.has('push.activity')).toBe(true);
    for (const ticket of ['a', 'b', 'a']) expect(await say({ ticket })).toEqual(ok({ endedAt: 0 }));
    expect(await kept()).toEqual(['b', 'a']);
    await spendTicket(path, 'b', 'activityTickets');
    expect(await kept()).toEqual(['a']);
    expect((await say({}))?.ok).toBe(false);
    expect(await say({ ticket: '' })).toEqual(ok({ endedAt: 0 }));
    expect(await kept()).toEqual([]);
    expect([(await readConfig(path)).relay.pushTickets, await route('status', {})?.({})]).toEqual([[], ok('routed')]);
  });

  it('drops only the phone that is gone, and changes nothing when asked', async () => {
    const { kept, say } = await desk();
    const minted = (d: string, e: number): string => `${Buffer.from(JSON.stringify({ d, k: 'a', e })).toString('base64url')}.sig`;
    const one = minted('aa', 1), two = minted('bb', 1);
    for (const ticket of [one, two, 'unreadable']) await say({ ticket });
    await say({ ask: true, ticket: '', gone: two });
    expect(await kept()).toEqual([one, two, 'unreadable']);
    // Minted anew since it was kept: the same phone all the same.
    for (const gone of [minted('aa', 2), 'another']) await say({ gone });
    expect(await kept()).toEqual([two, 'unreadable']);
    await say({ gone: 'unreadable' });
    expect(await kept()).toEqual([two]);
    await say({ gone: two, ticket: one });
    expect(await kept()).toEqual([one]);
    for (const params of [{ gone: '' }, { gone: 1 }, { ask: false }]) expect((await say(params))?.ok).toBe(false);
    expect(await kept()).toEqual([one]);
  });

  it('answers every form with when the last activity ended, read back from the config', async () => {
    const { path, say } = await desk();
    await say({ ticket: 'a' });
    // Not awaited first: the answer waits its turn behind the write.
    const ending = keepEnded(path, 1_800_000_000_123);
    for (const params of [{ ask: true }, { ticket: 'b' }, { gone: 'a' }, { ticket: '' }]) expect(await say(params)).toEqual(ok({ endedAt: 1_800_000_000_123 }));
    expect(await ending).toEqual(ok(undefined));
    expect((await readConfig(path)).relay.activityEndedAt).toBe(1_800_000_000_123);
  });
});
