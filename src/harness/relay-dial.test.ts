// The daemon's half of what a phone may do (security pass 2026-09-25). RELAY_NEVER was read on method names alone,
// and `turn.run` is a method a phone may call: its line reached the `!` shell, which runs unjailed as the owner, and
// every slash command — /forget and /drop, the two RELAY_NEVER names, and /mode and `/model add` besides.
import { existsSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CUT_ALREADY, RAN_ALREADY, RELAY, RELAY_WIRE, RUNNING_ALREADY, type DaemonDown, type RelayAnswer } from '../core/relay.js';
import { createBus, type EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { AT_WINDOW, freshStore, offlineFront } from './fixture.js';
import { until } from '../workers/fixture.js';
import { handlersFor } from './handlers.js';
import { answerSealed, startRelayDial, type Dial } from './relay-dial.js';
import { onceIn, underId, type Once } from './once.js';
import { answerOf, commandMemory, localRelay, phoneCall, TEST_TOKENS } from './relay-fixture.js';
import { seal, sealContext, unseal } from '../core/seal.js';

const REFUSED = 'not something a phone may do';
const textOf = (a: RelayAnswer): string => JSON.stringify(a.result ?? a.error ?? '');
/** A front offline, its handlers, and a phone's dial to it. */
const phoneFront = async (o: Parameters<typeof offlineFront>[0] = {}) => {
  const b = await offlineFront(o);
  const { handlers } = handlersFor(b);
  const dial = { url: '', id: 'phone-test', ...TEST_TOKENS, token: '', bus: b.bus, route: (method: string) => handlers.get(method) ?? null, log: () => undefined };
  return { b, handlers, dial };
};

describe('a turn from the phone', () => {
  it('never reaches the `!` shell or a command a phone may not run, and still runs the ones it may', async () => {
    const { b, handlers, dial } = await phoneFront();
    const phone = (params: unknown): Promise<RelayAnswer> => answerOf(dial, { id: '1', method: 'turn.run', params });
    const marker = join(b.repo, 'from-the-phone');
    expect(textOf(await phone({ input: `!touch ${marker}` }))).toContain(REFUSED);
    // A phone that says it is at the terminal is still a phone: the daemon marks the turn, not the caller.
    await phone({ input: `!touch ${marker}`, door: 'here' });
    expect(existsSync(marker)).toBe(false);
    const dial0 = b.tasks.profile();
    for (const input of ['/forget 1', '/drop 1', '/mode full-auto', '/model add evil https://evil.example KEY']) expect(textOf(await phone({ input })), input).toContain(REFUSED);
    expect(b.tasks.profile()).toBe(dial0);
    expect(textOf(await phone({ input: '/status' }))).not.toContain(REFUSED);
    // A room's outcomes are the phone's to approve (rooms task row 6): its gate and what it did, never its files.
    for (const input of ['/done 1', '/turns 1']) expect(textOf(await phone({ input })), input).not.toContain(REFUSED);
    for (const input of ['/undo 1', '/again codex 1']) expect(textOf(await phone({ input })), input).toContain(REFUSED);
    // The effort dial is the repo's own speed and depth (owner, 2026-10-01): a phone turns it, and status says it.
    expect(textOf(await phone({ input: '/effort high' }))).not.toContain(REFUSED);
    expect(textOf(await phone({ input: '/effort fast yes' }))).toContain(REFUSED);
    expect(b.tasks.effort()).toBe('high');
    expect(JSON.stringify(await handlers.get('status')?.({}))).toContain('"effort":"high"');
    // Typed at this machine, the same `!` line is the developer's own, and runs.
    await handlers.get('turn.run')?.({ input: `!touch ${marker}` }, undefined, AT_WINDOW);
    expect(existsSync(marker)).toBe(true);
    await b.stop();
  });
});

// The owner, 2026-11-25: a task held on an untested CLI said "run it attended: the dial below full-auto", and a phone
// had no dial. A phone lowers it toward more asking — lifting shadow with it — and never raises it.
describe('the dial from a phone', () => {
  it('moves toward more asking, out of shadow, and never back up or to full-auto', async () => {
    // A dial that was moved: full-auto asked for on it is in shadow, as a folder nobody dialled never is (`shadow.ts switchedOn`).
    const { b, dial } = await phoneFront({ dial: 'auto-edits' });
    const phone = async (input: string): Promise<string> => textOf(await answerOf(dial, { id: input, method: 'turn.run', params: { input } }));
    b.tasks.setProfile('full-auto');
    // In shadow: the dial reads full-auto, and a bare `/mode` from the phone is still answered.
    expect([b.tasks.profile(), b.tasks.shadow().state, (await phone('/mode')).includes(REFUSED)]).toEqual(['full-auto', 'shadow', false]);
    expect(await phone('/mode full-auto')).toContain('/mode full-auto is not something a phone may do — a phone moves the dial only toward more asking; full-auto is set at your Mac.');
    expect(await phone('/mode auto-edits')).toContain('Mode: auto-edits');
    expect([b.tasks.profile(), b.tasks.shadow().state]).toEqual(['auto-edits', 'off']);
    expect(await phone('/mode full-auto')).toContain('It is at auto-edits; from a phone it can go to auto-edits · manual · plan.');
    expect(await phone('/mode manual')).toContain('Mode: manual');
    expect(await phone('/mode auto-edits')).toContain('auto-edits is set at your Mac');
    expect(b.tasks.profile()).toBe('manual');
    await b.stop();
  });
});

// A phone's calls ran one batch at a time: the dial did not poll again until every call in hand had answered. A
// `turn.run` streaming its reply held the phone's next answer for as long as it spoke, and a `task.merge` that
// raised the dirty-checkout card held the very answer that card was waiting for (found reading the dial for the
// phone app, M14).
describe('the dial, with a call still in hand', () => {
  it('answers the next call at once', async () => {
    const stub = await localRelay();
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const route = (method: string) =>
      method === 'task.merge'
        ? async () => {
            await held;
            return ok('merged task #39');
          }
        : () => Promise.resolve(ok({ busy: false }));
    const dial = startRelayDial({ url: stub.url, id: 'mac', ...TEST_TOKENS, token: TEST_TOKENS.daemonToken, bus: createBus(), route, log: () => undefined, once: commandMemory() });
    await until(() => dial.connects() > 0, 5000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const call = (id: string, method: string): Promise<unknown> => phoneCall(stub.url, 'mac', { id, method, params: {} });
    const merging = call('merge', 'task.merge');
    let merged = false;
    void merging.then(() => {
      merged = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    // At once is before the held call is let go: a dial that waits on it never answers, and the case times out.
    expect(await call('status', 'status')).toEqual({ id: 'status', result: { busy: false } });
    expect(merged).toBe(false);
    release();
    expect(await merging).toEqual({ id: 'merge', result: 'merged task #39' });
    dial.stop();
    await stub.close();
  }, 15_000);
});

describe('a dial cut for a phone', () => {
  it('ends the calls it runs, waits for them, and carries no more', async () => {
    const stub = await localRelay();
    let started = 0, ended = 0;
    const route = () => (_params: unknown, cut?: AbortSignal): Promise<Result<unknown, string>> => {
      started += 1;
      return new Promise((resolve) => { cut?.addEventListener('abort', () => { ended += 1; resolve(err('cut')); }, { once: true }); });
    };
    const dial = startRelayDial({ ...TEST_TOKENS, route, once: commandMemory(), url: stub.url, id: 'mac', token: TEST_TOKENS.daemonToken, bus: createBus(), log: () => undefined }), soon = (): Promise<unknown> => new Promise((done) => { setTimeout(done, 200); });
    await until(() => dial.connects() === 1, 5000);
    await soon();
    void phoneCall(stub.url, 'mac', { id: 'turn', method: 'turn.run', params: { input: 'go' } }).catch(() => undefined);
    await until(() => started === 1, 5000);
    await dial.cut();
    expect([ended, dial.phone()]).toEqual([1, false]);
    void phoneCall(stub.url, 'mac', { id: 'later', method: 'status', params: {} }).catch(() => undefined);
    await soon();
    expect(started).toBe(1);
    await stub.close();
  }, 15_000);
});

/** A phone's call as the relay carries it: sealed for `daemon`. */
const boxed = async (o: { readonly id: string; readonly at: number; readonly key?: string; readonly daemon?: string }): Promise<{ readonly id: string; readonly box: string }> => ({
  id: o.id,
  box: await seal(o.key ?? TEST_TOKENS.sealKey, sealContext.call(o.daemon ?? 'mac'), { id: o.id, method: 'task.merge', params: {}, at: o.at }),
});

// The hosted relay (2026-10-01): the relay carries boxes it cannot open, so the daemon is the one that refuses a
// call it did not seal for, one too old, and one it has run already — a relay that kept a box gets nothing done twice.
describe('a sealed call at the daemon', () => {
  const input = { url: '', id: 'mac', ...TEST_TOKENS, token: '', bus: createBus(), route: () => () => Promise.resolve(ok('done')), log: () => undefined, once: commandMemory() };

  /** A daemon that counts what it runs, and what it answers a box at a moment, opened. */
  type Answer = () => Promise<Result<string, string>>;
  const counting = (answer?: Answer, given?: Once): { readonly ran: Once; readonly runs: () => number; readonly said: (c: { readonly id: string; readonly box: string }, at: number) => Promise<unknown> } => {
    // The memory's clock is the moment each box reaches the daemon: a day later is a day later to it too.
    let clock = Date.now();
    const ran = given ?? commandMemory(() => clock);
    let runs = 0;
    const counted = { ...input, route: () => () => (runs += 1, answer?.() ?? Promise.resolve(ok(`run ${String(runs)}`))) };
    return {
      ran,
      runs: () => runs,
      said: async (c, at) => {
        clock = at;
        const a = await answerSealed(counted, ran, c, at);
        const opened = await unseal(TEST_TOKENS.sealKey, sealContext.answer('mac'), a.box ?? '');
        return opened.ok ? opened.value : a.error;
      },
    };
  };

  it('runs a fresh call once, and answers a replay or a stale one without running it', async () => {
    const d = counting();
    const now = Date.now();
    const first = await boxed({ id: 'c1', at: now });
    expect(await d.said(first, now)).toEqual({ id: 'c1', result: 'run 1' });
    expect(await d.said(first, now + 1000)).toEqual({ id: 'c1', error: RAN_ALREADY });
    expect(await d.said(await boxed({ id: 'c2', at: now - 120_000 }), now)).toEqual({ id: 'c2', error: 'an old call, not run again' });
    expect(d.runs()).toBe(1);
  });

  it('does not run a socket or phone command when its run record cannot be read', async () => {
    const store = freshStore();
    const commandEnd = vi.fn(store.commandEnd);
    const commandForget = vi.fn(store.commandForget);
    const ran = onceIn({ commandBegin: () => err(new Error('store unreadable')), commandEnd, commandForget });
    const run = vi.fn(() => Promise.resolve(ok('ran')));
    const d = counting(undefined, ran);
    const now = Date.now();
    const message = 'Briefy could not tell whether this already ran, so it did not run this request.';
    for (let send = 0; send < 2; send += 1) {
      expect(await underId(ran, 'socket', run)).toEqual(err(message));
      expect(await d.said(await boxed({ id: 'line', at: now }), now)).toEqual({ id: 'line', error: message });
    }
    expect(run).not.toHaveBeenCalled();
    expect(d.runs()).toBe(0);
    expect(commandEnd).not.toHaveBeenCalled();
    expect(commandForget).not.toHaveBeenCalled();
    expect(ran.begin('unreadable')).toEqual({ state: 'unknown' });
  });

  // The owner, 2026-10-01: a line typed while the Mac slept waits on the phone and is sent again under its first id.
  it('runs a line sent again under its first id once, however long the Mac slept, and says it ran already', async () => {
    const d = counting();
    const now = Date.now();
    expect(await d.said(await boxed({ id: 'line', at: now }), now)).toEqual({ id: 'line', result: 'run 1' });
    const hoursLater = now + 6 * 3_600_000;
    expect(await d.said(await boxed({ id: 'line', at: hoursLater }), hoursLater)).toEqual({ id: 'line', error: RAN_ALREADY });
    expect(d.runs()).toBe(1);
    const dayLater = now + RELAY.ranMs + 1;
    await d.said(await boxed({ id: 'other', at: dayLater }), dayLater);
    // A day on, the memory has let the line go: it is new to it again.
    expect(d.ran.begin('line').state).toBe('new');
  });

  // R20 review (2026-10-01): a refused call did nothing, so it is forgotten, and the line sent again can still run.
  it('forgets a call it refused, so the same line sent again when Briefy is free runs then', async () => {
    let busy = true;
    const d = counting(() => Promise.resolve(busy ? err('a turn is already running') : ok('ran')));
    const now = Date.now();
    expect(await d.said(await boxed({ id: 'line', at: now }), now)).toEqual({ id: 'line', error: 'a turn is already running' });
    busy = false;
    expect(await d.said(await boxed({ id: 'line', at: now + 20_000 }), now + 20_000)).toEqual({ id: 'line', result: 'ran' });
    expect(await d.said(await boxed({ id: 'line', at: now + 40_000 }), now + 40_000)).toEqual({ id: 'line', error: RAN_ALREADY });
  });

  // 2026-11-24: a turn that had run tools and then ended in an error — Esc at the Mac, a vendor's limit — was forgotten as if
  // it had been refused, and the phone's send of it again, the relay's ten seconds long over, ran the whole line twice.
  it.each<[string, Answer, string]>([
    ['failed', () => Promise.resolve(err('stopped — it had run 2 calls')), 'stopped — it had run 2 calls'],
    ['threw', () => Promise.reject(new Error('the disk went')), 'the disk went'],
  ])('never runs again a line that began and then %s: sent again, across a restart too, it hears the same words', async (_what, answer, error) => {
    const store = freshStore();
    const before = counting(answer, onceIn(store, { life: 'before' }));
    const after = counting(() => Promise.resolve(ok('ran')), onceIn(store, { life: 'after' }));
    const now = Date.now();
    expect(await before.said(await boxed({ id: 'line', at: now }), now)).toEqual({ id: 'line', error });
    const later = now + 20_000;
    for (const daemon of [before, after]) expect(await daemon.said(await boxed({ id: 'line', at: later }), later)).toEqual({ id: 'line', error });
    expect([before.runs(), after.runs()]).toEqual([1, 0]);
    // Said anew, under an id of its own, it is a new line.
    expect(await after.said(await boxed({ id: 'anew', at: later }), later)).toEqual({ id: 'anew', result: 'ran' });
  });

  it('forgets a call it has no method for: nothing of it ran', async () => {
    const ran = commandMemory();
    await answerSealed({ ...input, route: () => null }, ran, await boxed({ id: 'x', at: Date.now() }));
    expect(ran.begin('x').state).toBe('new');
  });

  it('answers a line sent again while its first send still runs that it is running, and runs it once', async () => {
    let finish: (v: Result<string, string>) => void = () => undefined;
    let begin: () => void = () => undefined;
    const begun = new Promise<void>((resolve) => { begin = resolve; });
    const d = counting(() => new Promise((resolve) => { finish = resolve; begin(); }));
    const now = Date.now();
    const first = d.said(await boxed({ id: 'line', at: now }), now);
    // Each send opens its box before it claims the line, so the second is sent only once the first runs: sent at
    // once, it can open first, run the line itself and wait on an answer nothing gives.
    await begun;
    expect(await d.said(await boxed({ id: 'line', at: now + 15_000 }), now + 15_000)).toEqual({ id: 'line', error: RUNNING_ALREADY });
    finish(ok('ran'));
    expect(await first).toEqual({ id: 'line', result: 'ran' });
    expect(d.runs()).toBe(1);
  });

  // Scale step 6c: the memory is the store's, so a daemon that restarted still knows a line it ran — or was running.
  it('knows a line across a restart: run once, said to have run after; one cut mid-run is never run again', async () => {
    const store = freshStore();
    const now = Date.now();
    const before = counting(() => Promise.resolve(ok('ran')), onceIn(store, { life: 'before' }));
    const after = counting(() => Promise.resolve(ok('ran')), onceIn(store, { life: 'after' }));
    expect(await before.said(await boxed({ id: 'line', at: now }), now)).toEqual({ id: 'line', result: 'ran' });
    expect(await after.said(await boxed({ id: 'line', at: now }), now)).toEqual({ id: 'line', error: RAN_ALREADY });
    // Begun by the daemon before the restart, which ended before it did.
    before.ran.begin('cut');
    expect(await after.said(await boxed({ id: 'cut', at: now }), now)).toEqual({ id: 'cut', error: CUT_ALREADY });
    expect(before.runs() + after.runs()).toBe(1);
  });

  it('refuses a box sealed with another key or for another daemon', async () => {
    const ran = commandMemory();
    for (const c of [await boxed({ id: 'x', at: Date.now(), key: 'B'.repeat(43) }), await boxed({ id: 'y', at: Date.now(), daemon: 'other' })]) {
      expect((await answerSealed(input, ran, c)).error).toContain('did not open');
    }
    // Neither was taken into the memory: both are new to it.
    expect([ran.begin('x').state, ran.begin('y').state]).toEqual(['new', 'new']);
  });
});

describe('the relay and the daemon over the socket', () => {
  it('lets in the daemon that claimed the id and the phone it vouches for, and nobody else', async () => {
    const stub = await localRelay();
    const route = () => () => Promise.resolve(ok({ busy: false }));
    const dial = startRelayDial({ url: stub.url, id: 'mac', ...TEST_TOKENS, token: TEST_TOKENS.daemonToken, bus: createBus(), route, log: () => undefined, once: commandMemory() });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await phoneCall(stub.url, 'mac', { id: 's', method: 'status' })).toEqual({ id: 's', result: { busy: false } });
    expect((await phoneCall(stub.url, 'mac', { id: 'w', method: 'status' }, 'wrong')).error).toContain('401');
    // Another daemon on the claimed id is refused: its socket never opens, and the first one keeps the id.
    const thief = startRelayDial({ url: stub.url, id: 'mac', ...TEST_TOKENS, token: 'not-d', bus: createBus(), route: () => () => Promise.resolve(ok('stolen')), log: () => undefined, once: commandMemory() });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await phoneCall(stub.url, 'mac', { id: 's2', method: 'status' })).toEqual({ id: 's2', result: { busy: false } });
    thief.stop();
    dial.stop();
    await stub.close();
  }, 15_000);

  // The daemon's stop closes the store after the dial's, and the dial's socket closed later still: its `down` then threw
  // out of the bus (`database is not open`), all five crash exits on 10-20 and 10-21 (scale step 0c).
  it('says nothing on the bus once stopped: `down` in the stop, and no socket for a dial stopped as it dials', async () => {
    const stub = await localRelay();
    const heard = (id: string): { readonly said: boolean[]; readonly dial: Dial } => {
      const bus = createBus();
      const said: boolean[] = [];
      bus.subscribe((e) => { if (e.type === 'relay.changed') said.push(e.up); });
      return { said, dial: startRelayDial({ url: stub.url, id, ...TEST_TOKENS, token: TEST_TOKENS.daemonToken, bus, route: () => null, log: () => undefined, once: commandMemory() }) };
    };
    const early = heard('stopped-early');
    early.dial.stop();
    const up = heard('mac');
    await until(() => up.said.length > 0, 5000);
    up.dial.stop();
    const inStop = [...up.said];
    await new Promise((resolve) => setTimeout(resolve, 300));
    await stub.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([early.said, inStop, up.said]).toEqual([[], [true, false], [true, false]]);
  }, 15_000);
});

/** The socket a dial opened, with no relay at its other end: a case opens it, speaks down it and closes it. */
class StagedSocket extends EventTarget {
  public static readonly made: StagedSocket[] = [];
  public readyState = 0;
  public readonly send = vi.fn();
  public constructor() {
    super();
    StagedSocket.made.push(this);
  }
  public open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  public hear(down: DaemonDown): void {
    this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(down) }));
  }
  public close(code = 1000, reason = ''): void {
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event('close'), { code, reason }));
  }
}

// 2026-11-24: "the socket closed; dialing again" said neither why nor after how long, and used up the outage's one line, so
// the answer that close cost a phone was never said.
describe('what an outage is logged as', () => {
  const PAIRING = { id: 'relay-id', token: 'daemon-token', phoneToken: 'phone-token', sealKey: TEST_TOKENS.sealKey };
  const closed = (said: string): string => `relay: the socket closed; dialing again (${said})`;
  const CUT = closed('code 1006 · "Connection ended" · up 0 ms');
  /** Sealing and hashing are off this loop: what a case waits for, it waits for on a loaded machine too. */
  const WAIT = { timeout: 10_000 };
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** A dial with its first staged socket open: its bus, what it logged, the clock a case moves, and the nth socket it opens
   *  once its wait to dial again is over. */
  const dialed = async (): Promise<{ readonly dial: Dial; readonly bus: EventBus; readonly logged: string[]; readonly skip: (ms: number) => void; readonly first: StagedSocket; readonly redialed: (n: number) => Promise<StagedSocket> }> => {
    StagedSocket.made.length = 0;
    vi.stubGlobal('WebSocket', StagedSocket);
    const bus = createBus();
    const logged: string[] = [];
    let now = 1_000_000;
    const route = () => () => Promise.resolve(ok('merged'));
    const dial = startRelayDial({ url: 'http://relay.test', ...PAIRING, bus, route, log: (line) => logged.push(line), now: () => now, once: commandMemory() });
    const nth = async (n: number): Promise<StagedSocket> => {
      await expect.poll(() => StagedSocket.made.length, WAIT).toBe(n);
      const made = StagedSocket.made.at(-1);
      if (made === undefined) throw new Error('no socket was opened');
      return made;
    };
    const first = await nth(1);
    first.open();
    return { dial, bus, logged, skip: (ms) => { now += ms; }, first, redialed: (n) => { vi.advanceTimersByTime(RELAY.retryMs); return nth(n); } };
  };

  it('says the close code, the reason given and how long the socket was up, and nothing of the pairing', async () => {
    const d = await dialed();
    d.skip(252_000);
    d.first.close(1012, `restarting ${PAIRING.id} ${PAIRING.token} ${PAIRING.phoneToken} ${PAIRING.sealKey}\n"now"`);
    d.dial.stop();
    expect(d.logged).toEqual([closed(String.raw`code 1012 · "restarting … … … …\n\"now\"" · up 4m12s`)]);
  });

  it('says of a dial nothing answered, on a real socket, that it never opened', async () => {
    const logged: string[] = [];
    const dial = startRelayDial({ url: 'http://127.0.0.1:1', ...PAIRING, bus: createBus(), route: () => null, log: (line) => logged.push(line), once: commandMemory() });
    await expect.poll(() => logged.length, WAIT).toBe(1);
    dial.stop();
    expect(logged[0]).toMatch(/^relay: the socket closed; dialing again \(code \d+ · .+ · never opened\)$/u);
  });

  it('says the close though an event could not be sent in the moment before it', async () => {
    const d = await dialed();
    d.first.hear({ t: 'watch', on: true });
    await expect.poll(() => d.first.send.mock.calls.length, WAIT).toBe(1);
    d.first.readyState = 2;
    d.bus.emit({ type: 'theme.changed', theme: 'paper' });
    vi.advanceTimersByTime(RELAY.batchMs);
    await expect.poll(() => d.logged.length, WAIT).toBe(1);
    d.first.close(1006, 'Connection ended');
    d.dial.stop();
    expect(d.logged).toEqual(['relay: events not delivered: the relay is not connected', CUT]);
  });

  it('says a lost answer beside the close that lost it: each once an outage, however many calls and redials it cost', async () => {
    const d = await dialed();
    /** Two calls in hand as `socket` closes, and their answers with nowhere to go. */
    const cut = async (socket: StagedSocket, ids: readonly string[]): Promise<void> => {
      const calls = await Promise.all(ids.map((id) => boxed({ id, at: Date.now(), daemon: PAIRING.id })));
      socket.hear({ t: 'calls', calls });
      socket.close(1006, 'Connection ended');
      await expect.poll(() => d.dial.phone(), WAIT).toBe(false);
    };
    await cut(d.first, ['a', 'b']);
    // Two redials that never open are the same outage: nothing more is said of it.
    for (const n of [2, 3]) (await d.redialed(n)).close(1006, 'Failed to connect');
    const back = await d.redialed(4);
    back.open();
    await cut(back, ['c', 'd']);
    d.dial.stop();
    expect(d.logged).toEqual([CUT, 'relay: answers not delivered', CUT, 'relay: answers not delivered']);
  });
});

describe('events said before the socket opens', () => {
  it('wait, and reach the phone once it does', async () => {
    const stub = await localRelay();
    const bus = createBus();
    const logged: string[] = [];
    const dial = startRelayDial({ url: stub.url, id: 'early', ...TEST_TOKENS, token: TEST_TOKENS.daemonToken, bus, route: () => null, log: (line) => logged.push(line), once: commandMemory() });
    bus.emit({ type: 'theme.changed', theme: 'paper' });
    await new Promise((resolve) => setTimeout(resolve, 600));
    const first = await new Promise<string>((resolve) => {
      const req = get(`${stub.url}/p/early/stream`, { headers: { 'x-briefy-key': TEST_TOKENS.phoneToken } }, (res) => {
        res.once('data', (chunk: Buffer) => {
          resolve(chunk.toString('utf8'));
          req.destroy();
        });
      });
    });
    // The snapshot holds it, opened as the phone opens it: the seq it carries is the one it was given as it happened.
    expect(first).toMatch(/^event: snapshot\n/u);
    const boxes = [...first.matchAll(/"box":"([^"]+)"/gu)].map((m) => m[1] ?? '');
    const opened = await Promise.all(boxes.map((box) => unseal(TEST_TOKENS.sealKey, sealContext.event('early'), box)));
    expect(opened.some((o) => o.ok && JSON.stringify(o.value).includes('"theme":"paper"'))).toBe(true);
    // Each end's wire crossed (step 6a): the daemon's in its dial, the relay's in its hello and the phone's snapshot.
    expect(first).toContain(`"wire":{"relay":${String(RELAY_WIRE)},"daemon":${String(RELAY_WIRE)}}`);
    expect(logged).toContain(`relay: it speaks wire ${String(RELAY_WIRE)}; this daemon ${String(RELAY_WIRE)}`);
    dial.stop();
    await stub.close();
  }, 15_000);
});

// Sign in on the fly (2026-10-05): the `+` form's hidden key field reaches the daemon in `task.room`, a method a phone
// may call. The key crosses the relay only inside the seal — the relay routes a box it cannot open — and the daemon's
// answer, which crosses back the same way, never carries it, whatever became of the opening.
describe('a key typed into the form on the phone', () => {
  it('crosses the relay only sealed, and comes back in no answer', async () => {
    const KEY = 'AIzaSy-the-phone-typed-this-key-0123456789';
    const call = { id: 'k1', method: 'task.room', params: { cli: 'gemini', prompt: '', key: KEY }, at: Date.now() };
    const box = await seal(TEST_TOKENS.sealKey, sealContext.call('mac'), call);
    expect(box).not.toContain(KEY);
    expect(box).not.toContain('task.room');
    const opened = await unseal(TEST_TOKENS.sealKey, sealContext.call('mac'), box);
    expect(opened.ok && JSON.stringify(opened.value)).toContain(KEY);
    const b = await offlineFront();
    const { handlers } = handlersFor(b);
    const dial = { url: '', id: 'mac', ...TEST_TOKENS, token: '', bus: b.bus, route: (method: string) => handlers.get(method) ?? null, log: () => undefined };
    expect(textOf(await answerOf(dial, call))).not.toContain(KEY);
    await b.stop();
  });
});

// 2026-11-24 (the owner: start a project and see pictures from the phone): three calls joined the list, each narrow on
// its own (`project-create.ts`, `task-image.ts`). Reading any file of a repo did not.
describe('what a phone may call', () => {
  it('reaches the project and picture calls, and still never repo.read', async () => {
    const asked: string[] = [];
    const dial = { url: '', id: 'phone-test', ...TEST_TOKENS, token: '', bus: createBus(), route: (method: string) => () => (asked.push(method), Promise.resolve(ok(method))), log: () => undefined };
    for (const method of ['project.roots', 'project.create', 'task.image']) expect(await answerOf(dial, { id: method, method, params: {} })).toEqual({ id: method, result: method });
    for (const method of ['repo.read', 'folders.list', 'repo.attach']) expect(textOf(await answerOf(dial, { id: method, method, params: {} })), method).toContain(REFUSED);
    expect(asked).toEqual(['project.roots', 'project.create', 'task.image']);
  });
});
