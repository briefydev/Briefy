// The relay's half of the watch (relay cost, 2026-10-04): it tells the daemon when a phone listens, keeps each event
// once by its seq however often the daemon sends it again, and holds a late phone's snapshot for the daemon's replay
// — while what a phone reads stays as it was: the snapshot first, then one message per event.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RELAY, RELAY_WIRE, daemonDown, tokenHash, wireOf, type DaemonDown, type SealedEvent } from '../core/relay.js';
import { createRelayCore } from './relay-core.js';
import { watchesOf } from './relay-fixture.js';
import { handleRelay, type RelayRequest } from './relay-http.js';

const ev = (seq: number): SealedEvent => ({ seq, box: `box${String(seq)}` });
const seqs = (events: readonly SealedEvent[]): readonly number[] => events.map((e) => e.seq);

/** A daemon socket on the core: what it was sent, and its close. */
const socketOn = (core: ReturnType<typeof createRelayCore>): { readonly down: DaemonDown[]; readonly close: () => void } => {
  const down: DaemonDown[] = [];
  const close = core.attach((m) => {
    down.push(m);
  });
  return { down, close };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('the watch, as the relay says it', () => {
  it('is `on` as a stream opens, under an open stream as the daemon attaches, and with each lease; `off` as the last stream closes', () => {
    const core = createRelayCore();
    const first = socketOn(core);
    expect(watchesOf(first.down)).toEqual([]);
    const a = core.subscribe(() => undefined);
    const b = core.subscribe(() => undefined);
    core.lease();
    a.off();
    expect(watchesOf(first.down)).toEqual([true, true, true]);
    first.close();
    const second = socketOn(core);
    expect(watchesOf(second.down)).toEqual([true]);
    b.off();
    expect(watchesOf(second.down)).toEqual([true, false]);
    core.lease();
    expect(watchesOf(second.down)).toEqual([true, false]);
  });

  it('says nothing with no daemon attached, and still carries calls whatever the watch', async () => {
    const core = createRelayCore();
    const watch = core.subscribe(() => undefined);
    core.lease();
    const d = socketOn(core);
    watch.off();
    const asked = core.call({ id: 'c', box: 'x' }, RELAY.answerMs);
    core.answer([{ id: 'c', box: 'y' }]);
    expect(await asked).toEqual({ id: 'c', box: 'y' });
    expect(d.down).toEqual([{ t: 'hello', wire: RELAY_WIRE }, { t: 'watch', on: true }, { t: 'watch', on: false }, { t: 'calls', calls: [{ id: 'c', box: 'x' }] }]);
  });
});

describe('the relay\'s wire (step 6a)', () => {
  it('says its hello first to every daemon, the oldest too, and keeps the wire the last daemon dialed with', () => {
    const core = createRelayCore();
    const old = socketOn(core);
    expect(old.down[0]).toEqual({ t: 'hello', wire: RELAY_WIRE });
    expect(core.daemonWire()).toBe(0);
    old.close();
    const down: DaemonDown[] = [];
    core.attach((m) => down.push(m), 1);
    expect(down).toEqual([{ t: 'hello', wire: RELAY_WIRE }]);
    expect(core.daemonWire()).toBe(1);
  });

  it('reads a daemon\'s word for its wire, and none or nonsense as a daemon from before it', () => {
    expect([null, '', '0', '-1', '1.5', 'x', '1', '2'].map(wireOf)).toEqual([0, 0, 0, 0, 0, 0, 1, 2]);
  });

  it('is a frame an older daemon skips: its hello parses here, and no other kind of frame changed', () => {
    expect(daemonDown.safeParse({ t: 'hello', wire: 1 }).success).toBe(true);
    expect(daemonDown.safeParse({ t: 'hello', wire: 0 }).success).toBe(false);
    expect(daemonDown.safeParse({ t: 'watch', on: true, wire: 1 }).success).toBe(true);
  });
});

describe('an event the daemon sends again', () => {
  it('delivers temporary worker updates without evicting or replaying saved history', async () => {
    const core = createRelayCore();
    const got: SealedEvent[] = [];
    const first = core.subscribe((e) => got.push(e));
    core.pushEvents([ev(1)]);
    const live = Array.from({ length: RELAY.keptEvents + 1 }, (_, n) => ({ ...ev(n + 2), live: true as const }));
    core.pushEvents(live);
    expect(got).toHaveLength(live.length + 1);
    expect(core.recent()).toEqual([ev(1)]);
    first.off();
    const second = await openStream(core);
    expect(second.chunks[0]).toContain('"box":"box1"');
    expect(second.chunks[0]).not.toContain('"live":true');
    core.pushEvents([{ ...ev(999), live: true }]);
    expect(second.chunks[1]).toContain('"box":"box999","live":true');
    second.close();
  });

  it('is kept and delivered once by its seq, across a replay and a re-attach, and a new one behind it still goes', () => {
    const core = createRelayCore();
    const got: SealedEvent[] = [];
    core.subscribe((e) => got.push(e));
    const first = socketOn(core);
    core.pushEvents([ev(10), ev(11)]);
    core.pushEvents([ev(10), ev(11), ev(12)]);
    first.close();
    socketOn(core);
    core.pushEvents([ev(11), ev(12), ev(13)]);
    expect(seqs(got)).toEqual([10, 11, 12, 13]);
    expect(seqs(core.recent())).toEqual([10, 11, 12, 13]);
  });
});

describe('a phone stream that begins a watch', () => {
  it('is ready once the replay is in; at once with no daemon, or a watch already running', async () => {
    const core = createRelayCore();
    let readyAt = 0;
    void core.subscribe(() => undefined).ready.then(() => (readyAt = 1));
    await Promise.resolve();
    expect(readyAt).toBe(1);
    const late = createRelayCore();
    socketOn(late);
    const watch = late.subscribe(() => undefined);
    let replayed = false;
    void watch.ready.then(() => (replayed = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(replayed).toBe(false);
    late.pushEvents([ev(1)]);
    await watch.ready;
    let second = false;
    void late.subscribe(() => undefined).ready.then(() => (second = true));
    await Promise.resolve();
    expect(second).toBe(true);
  });

  it('gives up waiting after RELAY.replayWaitMs', async () => {
    vi.useFakeTimers();
    const core = createRelayCore();
    socketOn(core);
    let ready = false;
    void core.subscribe(() => undefined).ready.then(() => (ready = true));
    await vi.advanceTimersByTimeAsync(RELAY.replayWaitMs - 1);
    expect(ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ready).toBe(true);
  });
});

/** A phone's GET of its stream on `handleRelay`: what it writes, as it writes it. */
const openStream = async (core: ReturnType<typeof createRelayCore>): Promise<{ readonly chunks: string[]; readonly close: () => void }> => {
  const req: RelayRequest = { method: 'GET', path: '/p/mac/stream', query: () => 'k', header: () => null, body: () => Promise.resolve('') };
  const phone = await tokenHash('k');
  const answer = await handleRelay(() => core, () => Promise.resolve({ daemon: '', phone }), req);
  if (!('stream' in answer)) throw new Error(`no stream: ${answer.body}`);
  const chunks: string[] = [];
  let close: () => void = () => undefined;
  answer.stream(
    (chunk) => {
      chunks.push(chunk);
    },
    new Promise<void>((resolve) => {
      close = resolve;
    }),
  );
  return { chunks, close };
};

describe('a phone stream on the relay', () => {
  it('writes its snapshot after the replay, holding the replay in it, and every event after it once', async () => {
    const core = createRelayCore();
    core.pushEvents([ev(1)]);
    const daemon = socketOn(core);
    const phone = await openStream(core);
    expect(phone.chunks).toEqual([]);
    expect(watchesOf(daemon.down)).toEqual([true]);
    core.pushEvents([ev(1), ev(2), ev(3)]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    core.pushEvents([ev(3), ev(4)]);
    expect(phone.chunks).toHaveLength(2);
    expect(phone.chunks[0]).toMatch(/^event: snapshot\ndata: /u);
    expect(phone.chunks[0]).toContain(JSON.stringify([ev(1), ev(2), ev(3)]));
    expect(phone.chunks[1]).toBe(`data: ${JSON.stringify(ev(4))}\n\n`);
    phone.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(watchesOf(daemon.down)).toEqual([true, false]);
  });
});
