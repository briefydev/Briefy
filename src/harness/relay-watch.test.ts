// The daemon's half of the watch (relay cost, 2026-10-04): every event it sent woke a hosted relay's object, and a
// Mac whose agents worked all day kept one awake, and billed, all day for a phone in a pocket. Events now go up only
// while the relay says a phone watches; they are kept meanwhile under the seq each was given as it happened, and sent
// first when a watch begins. Run against a relay that only records what the daemon says, and on `briefy relay`'s own.
import { get } from 'node:http';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { listenChannel, type Peer } from '../browser/channel.js';
import { createBus, type EventBus } from '../core/events.js';
import { RELAY, RELAY_WIRE, daemonUp, relayPath, type DaemonDown, type DaemonUp, type SealedEvent } from '../core/relay.js';
import { ok } from '../core/result.js';
import { seal, sealContext, unseal } from '../core/seal.js';
import { until } from '../workers/fixture.js';
import { startRelayDial, type Dial } from './relay-dial.js';
import { commandMemory, localRelay, phoneCall, TEST_TOKENS } from './relay-fixture.js';

const SETTLE_MS = 400;
const WAIT_MS = 5_000;
const settle = (ms = SETTLE_MS): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms));

/** A relay that records every message the daemon sends up, and says down whatever a case tells it to. */
const recordingRelay = async (): Promise<{ readonly url: string; readonly ups: DaemonUp[]; readonly down: (m: DaemonDown) => void; readonly close: () => Promise<void> }> => {
  const ups: DaemonUp[] = [];
  let peer: Peer | null = null;
  const channel = await listenChannel({
    port: 0,
    admit: () => true,
    onPeer: (p) => {
      peer = p;
      p.onText((text) => {
        if (text === 'ping') return;
        const up = daemonUp.safeParse(JSON.parse(text));
        if (up.success) ups.push(up.data);
      });
    },
    onRequest: (_req, res) => res.end(),
  });
  if (!channel.ok) throw new Error(channel.error);
  return { url: `http://127.0.0.1:${String(channel.value.port)}`, ups, down: (m) => peer?.send(JSON.stringify(m)), close: channel.value.close };
};

const eventsOf = (ups: readonly DaemonUp[]): readonly (readonly SealedEvent[])[] => ups.flatMap((u) => (u.t === 'events' ? [u.events] : []));
const said = (bus: EventBus, theme: string): void => {
  bus.emit({ type: 'theme.changed', theme });
};
/** A word from the relay, and the time for the daemon to act on it. */
const told = async (relay: { readonly down: (m: DaemonDown) => void }, word: 'on' | 'off'): Promise<void> => {
  relay.down({ t: 'watch', on: word === 'on' });
  await settle();
};

/** A dial on `url`, its bus, and a clock a case may move. */
const dialOn = async (url: string, id = 'mac'): Promise<{ readonly dial: Dial; readonly bus: EventBus; readonly skip: (ms: number) => void }> => {
  const bus = createBus();
  let ahead = 0;
  const route = () => () => Promise.resolve(ok({ busy: false }));
  const dial = startRelayDial({ url, id, ...TEST_TOKENS, token: TEST_TOKENS.daemonToken, bus, route, log: () => undefined, now: () => Date.now() + ahead, once: commandMemory() });
  await until(() => dial.connects() > 0, WAIT_MS);
  await settle();
  return { dial, bus, skip: (ms) => (ahead += ms) };
};
/** A recording relay with a dial on it: what every case here starts from. */
const dialedRelay = async (): Promise<{ readonly relay: Awaited<ReturnType<typeof recordingRelay>> } & Awaited<ReturnType<typeof dialOn>>> => {
  const relay = await recordingRelay();
  return { relay, ...(await dialOn(relay.url)) };
};

describe('a phone at the other end', () => {
  it('is said on the bus as it comes to watch, as it leaves, and by a dial that stops', async () => {
    const relay = await recordingRelay(), bus = createBus(), heard: unknown[] = [];
    bus.subscribe((e) => { if (e.type === 'relay.changed') heard.push([e.up, e.phone]); });
    const dial = startRelayDial({ url: relay.url, id: 'mac', ...TEST_TOKENS, token: TEST_TOKENS.daemonToken, bus, route: () => null, log: () => undefined, once: commandMemory() });
    await until(() => heard.length > 0, WAIT_MS);
    for (const word of ['on', 'on', 'off', 'on'] as const) await told(relay, word);
    dial.stop();
    expect(heard).toEqual([[true, false], [true, true], [true, false], [true, true], [false, false]]);
    await relay.close();
  }, 15_000);
});

describe('the daemon, unwatched', () => {
  it('sends no event up, and still answers a call', async () => {
    const { relay, dial, bus } = await dialedRelay();
    for (const theme of ['clay', 'paper', 'clay']) said(bus, theme);
    await settle();
    expect(eventsOf(relay.ups)).toEqual([]);
    relay.down({ t: 'calls', calls: [{ id: 'c1', box: await seal(TEST_TOKENS.sealKey, sealContext.call('mac'), { id: 'c1', method: 'status', at: Date.now() }) }] });
    expect(await until(() => relay.ups.some((u) => u.t === 'answers'), WAIT_MS)).toBe(true);
    const answer = relay.ups.find((u) => u.t === 'answers');
    const box = answer?.t === 'answers' ? (answer.answers[0]?.box ?? '') : '';
    expect(await unseal(TEST_TOKENS.sealKey, sealContext.answer('mac'), box)).toEqual(ok({ id: 'c1', result: { busy: false } }));
    expect(eventsOf(relay.ups)).toEqual([]);
    dial.stop();
    await relay.close();
  }, 15_000);
});

describe('a watch', () => {
  it('coalesces encrypted worker updates only on a capable watched relay and never replays them', async () => {
    const { relay, dial, bus, skip } = await dialedRelay();
    const worker = bus.forRepo('/r');
    const delta = (text: string): void => { worker.emit({ type: 'worker.delta', taskId: '42', workerId: 'w', text }); };
    try {
      delta('before watching');
      await told(relay, 'on');
      delta('old relay');
      said(bus, 'old-relay-marker');
      await settle();
      expect(eventsOf(relay.ups).flat().filter((e) => e.live)).toEqual([]);
      relay.down({ t: 'hello', wire: RELAY_WIRE });
      await settle();
      delta('first partial');
      delta('latest partial');
      worker.emit({ type: 'worker.thinking', taskId: '42', workerId: 'w', subject: 'Checking', ended: false, tokens: 0 });
      worker.emit({ type: 'worker.calling', taskId: '42', workerId: 'w', callId: 'c', name: 'Bash', input: { command: 'npm test' }, lines: 0 });
      worker.emit({ type: 'worker.progress', taskId: '42', workerId: 'w', id: 'c', lines: ['one'] });
      worker.emit({ type: 'worker.progress', taskId: '42', workerId: 'w', id: 'c', lines: ['one', 'two'] });
      // The conversation's own turn at work crosses too, its newest word only.
      worker.emit({ type: 'turn.doing', turnId: 't1', text: 'reading' });
      worker.emit({ type: 'turn.doing', turnId: 't1', text: 'reading cart.js' });
      worker.emit({ type: 'turn.thinking', turnId: 't1', tokens: 40, ended: false });
      worker.emit({ type: 'task.worktree', taskId: '42', quiet: true });
      worker.emit({ type: 'worker.text', taskId: '42', workerId: 'w', text: 'committed' });
      expect(await until(() => eventsOf(relay.ups).flat().filter((e) => e.live).length === 6, WAIT_MS)).toBe(true);
      const batch = eventsOf(relay.ups).at(-1) ?? [];
      const opened = await Promise.all(batch.map((e) => unseal(TEST_TOKENS.sealKey, sealContext.event('mac'), e.box)));
      expect(opened.map((e) => e.ok ? e.value : null)).toEqual([
        expect.objectContaining({ type: 'worker.delta', text: 'latest partial', repo: '/r' }),
        expect.objectContaining({ type: 'worker.thinking', subject: 'Checking' }),
        expect.objectContaining({ type: 'worker.calling', callId: 'c' }),
        expect.objectContaining({ type: 'worker.progress', lines: ['one', 'two'] }),
        expect.objectContaining({ type: 'turn.doing', text: 'reading cart.js' }),
        expect.objectContaining({ type: 'turn.thinking', tokens: 40 }),
        expect.objectContaining({ type: 'worker.text', text: 'committed' }),
      ]);
      expect(batch.map((e) => e.live === true)).toEqual([true, true, true, true, true, true, false]);
      skip(RELAY.watchLeaseMs);
      delta('after lease');
      await told(relay, 'off');
      delta('after close');
      await told(relay, 'on');
      const replay = eventsOf(relay.ups).at(-1) ?? [];
      expect(replay.every((e) => e.live !== true)).toBe(true);
      expect(replay).toHaveLength(3);
      expect(eventsOf(relay.ups).flat().filter((e) => e.live)).toHaveLength(6);
    } finally {
      dial.stop();
      await relay.close();
    }
  }, 15_000);

  it('begins with what was kept, in one message, under the seqs it was given; live events follow; `off` stops them', async () => {
    const { relay, dial, bus } = await dialedRelay();
    said(bus, 'clay');
    said(bus, 'paper');
    await settle();
    await told(relay, 'on');
    const [replay = []] = eventsOf(relay.ups);
    expect(replay).toHaveLength(3);
    const [first = 0, second = 0, third = 0] = replay.map((e) => e.seq);
    expect([second - first, third - second]).toEqual([1, 1]);
    said(bus, 'clay');
    await settle();
    expect(eventsOf(relay.ups).map((b) => b.map((e) => e.seq))).toEqual([[first, second, third], [third + 1]]);
    await told(relay, 'off');
    said(bus, 'paper');
    await settle();
    expect(eventsOf(relay.ups)).toHaveLength(2);
    // A watch again sends the kept events again, each under the seq it had: the relay drops the ones it holds.
    await told(relay, 'on');
    expect(eventsOf(relay.ups)[2]?.map((e) => e.seq)).toEqual([first, second, third, third + 1, third + 2]);
    dial.stop();
    await relay.close();
  }, 15_000);

  it('ends when its lease runs out with no word since, and a word again begins it', async () => {
    const { relay, dial, bus, skip } = await dialedRelay();
    // A phone watching is a client an idle daemon waits for; a relay merely dialed is not (`idle.ts`).
    const phone = [dial.phone()];
    await told(relay, 'on');
    phone.push(dial.phone());
    said(bus, 'clay');
    await settle();
    expect(eventsOf(relay.ups)).toHaveLength(2);
    skip(RELAY.watchLeaseMs);
    expect([...phone, dial.phone()]).toEqual([false, true, false]);
    said(bus, 'paper');
    // The lease ran out: the event is kept, and nothing goes up.
    expect(await settle().then(() => eventsOf(relay.ups))).toHaveLength(2);
    await told(relay, 'on');
    expect(eventsOf(relay.ups)).toHaveLength(3);
    expect(eventsOf(relay.ups)[2]).toHaveLength(3);
    dial.stop();
    await relay.close();
  }, 15_000);
});

/** The first message on a phone's stream: its snapshot, read. */
const snapshotOf = (url: string, id: string): Promise<{ readonly events: readonly SealedEvent[]; readonly chunk: string }> =>
  new Promise((resolve) => {
    const req = get(`${url}${relayPath.stream(id)}`, { headers: { 'x-briefy-key': TEST_TOKENS.phoneToken } }, (res) => {
      res.once('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        const snapshot = z.object({ events: z.array(z.object({ seq: z.number(), box: z.string() })) }).safeParse(JSON.parse(text.split('data: ')[1] ?? '{}'));
        resolve({ events: snapshot.success ? snapshot.data.events : [], chunk: text });
        req.destroy();
      });
    });
  });

describe('a phone that opens late, on `briefy relay`', () => {
  it('reads the recent conversation in its snapshot, and after a daemon restart reads each event once and none lost', async () => {
    const stub = await localRelay();
    const first = await dialOn(stub.url);
    said(first.bus, 'clay');
    said(first.bus, 'paper');
    await settle();
    const before = await snapshotOf(stub.url, 'mac');
    expect(before.chunk).toMatch(/^event: snapshot\n/u);
    expect(before.events).toHaveLength(3);
    first.dial.stop();
    await settle();
    // The Mac restarts: a new dial, its seqs counted on from a later clock; the relay kept the first run's.
    const second = await dialOn(stub.url);
    said(second.bus, 'clay');
    await settle();
    const after = await snapshotOf(stub.url, 'mac');
    const seqs = after.events.map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs.slice(0, 3)).toEqual(before.events.map((e) => e.seq));
    expect(seqs).toHaveLength(5);
    expect(Math.min(...seqs.slice(3))).toBeGreaterThan(Math.max(...seqs.slice(0, 3)));
    expect(await phoneCall(stub.url, 'mac', { id: 's', method: 'status' })).toEqual({ id: 's', result: { busy: false } });
    second.dial.stop();
    await stub.close();
  }, 20_000);
});
