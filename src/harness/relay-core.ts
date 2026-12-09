// The relay, as a state machine with no transport (M14.1): one instance per daemon id, driven by `briefy relay` on
// this machine and by a Durable Object in production — the same code, so the hop a phone takes is the hop the eval
// takes. It keeps the last events for a late phone, hands a phone's calls to the daemon's socket (or holds them
// until it is back), and wakes whoever waits on an answer. Every event, call and answer is a sealed box
// (`core/seal.ts`) it routes and never opens.
//
// The watch (relay cost, 2026-10-04): the daemon sends events only while a phone listens, so the core tells it when
// one does — `on` as a stream opens, as the daemon's socket attaches under an open stream, and with each heartbeat;
// `off` as the last stream closes. A watch that begins brings the daemon's kept events up again (its replay): an event
// carries the seq it was given when it happened, so one the core holds already is dropped, and a phone sees each once.
import { RELAY, RELAY_WIRE, type DaemonDown, type SealedAnswer, type SealedCall, type SealedEvent } from '../core/relay.js';

/** A phone's stream on the core: its events, and when its snapshot may be written. */
type Watch = {
  readonly off: () => void;
  /** Settles once the daemon's replay is in: at once with no daemon attached or a watch already running, and after
   *  RELAY.replayWaitMs at most — a daemon that says nothing does not hold the phone. */
  readonly ready: Promise<void>;
};

export type RelayCore = {
  /** The daemon sent events: each seq not seen before is kept, and delivered to every phone stream. */
  readonly pushEvents: (events: readonly SealedEvent[]) => void;
  /** The daemon answered calls. */
  readonly answer: (answers: readonly SealedAnswer[]) => void;
  /** A phone made a call: handed to the daemon; resolves with the answer, or the relay's own error in time. */
  readonly call: (c: SealedCall, waitMs: number) => Promise<SealedAnswer>;
  /** The daemon's socket is open: the relay's hello goes first, then what waits, and every later call and watch as it
   *  comes. `wire` is what the daemon said as it dialed (`wireOf`: 0 for a daemon from before the wire). The returned
   *  function is its close. */
  readonly attach: (send: (down: DaemonDown) => void, wire?: number) => () => void;
  /** The wire of the daemon last attached, 0 for none said: a phone's snapshot carries it. */
  readonly daemonWire: () => number;
  /** What a phone that connects now should see first. */
  readonly recent: () => readonly SealedEvent[];
  /** Every event as it arrives, for a phone's stream; the daemon is asked to watch while one is open. */
  readonly subscribe: (l: (e: SealedEvent) => void) => Watch;
  /** A stream's heartbeat: the watch's lease, said again. */
  readonly lease: () => void;
  /** When the daemon was last heard: the phone says "live" or "your Mac is away". */
  readonly daemonSeenAt: () => number;
  /** The daemon was heard — a message, or a ping its relay answered for it. */
  readonly heard: () => void;
};

type Waiting = { readonly resolve: (a: SealedAnswer) => void; readonly timer: ReturnType<typeof setTimeout> };
type Replay = { readonly done: Promise<void>; readonly settle: () => void };

export const createRelayCore = (now: () => number = Date.now): RelayCore => {
  const kept: SealedEvent[] = [];
  const held: SealedCall[] = [];
  const waiting = new Map<string, Waiting>();
  const listeners = new Set<(e: SealedEvent) => void>();
  let deliver: ((down: DaemonDown) => void) | null = null;
  let seenAt = 0;
  let daemonWire = 0;
  /** A watch said on this socket, and no `off` since. */
  let watched = false;
  /** The replay a beginning watch waits for, until it comes or RELAY.replayWaitMs passes. */
  let replay: Replay | null = null;

  const settle = (): void => {
    replay?.settle();
  };
  const awaitReplay = (): Replay => {
    let resolve: () => void = () => undefined;
    const done = new Promise<void>((r) => {
      resolve = r;
    });
    const r: Replay = {
      done,
      settle: () => {
        clearTimeout(timer);
        if (replay === r) replay = null;
        resolve();
      },
    };
    const timer = setTimeout(r.settle, RELAY.replayWaitMs);
    return r;
  };
  /** `on`, while a stream is open and a daemon is there to hear it; the first since the daemon was unwatched waits
   *  for its replay. */
  const watchOn = (): void => {
    const send = deliver;
    if (send === null || listeners.size === 0) return;
    send({ t: 'watch', on: true });
    // A socket that turned out gone detached as it was written to: there is no replay to wait for.
    if (watched || deliver !== send) return;
    watched = true;
    replay = awaitReplay();
  };

  return {
    pushEvents: (events) => {
      seenAt = now();
      settle();
      for (const e of events) {
        if (e.live === true) {
          for (const l of listeners) l(e);
          continue;
        }
        if (kept.some((k) => k.seq === e.seq)) continue;
        kept.push(e);
        for (const l of listeners) l(e);
      }
      if (kept.length > RELAY.keptEvents) kept.splice(0, kept.length - RELAY.keptEvents);
    },
    answer: (answers) => {
      seenAt = now();
      for (const a of answers) {
        const w = waiting.get(a.id);
        if (w === undefined) continue;
        clearTimeout(w.timer);
        waiting.delete(a.id);
        w.resolve(a);
      }
    },
    call: (c, waitMs) =>
      new Promise((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(c.id);
          const at = held.findIndex((h) => h.id === c.id);
          if (at >= 0) held.splice(at, 1);
          resolve({ id: c.id, error: 'the daemon did not answer in time' });
        }, waitMs);
        waiting.set(c.id, { resolve, timer });
        if (deliver === null) held.push(c);
        else deliver({ t: 'calls', calls: [c] });
      }),
    attach: (send, wire = 0) => {
      seenAt = now();
      deliver = send;
      daemonWire = wire;
      watched = false;
      send({ t: 'hello', wire: RELAY_WIRE });
      if (held.length > 0) send({ t: 'calls', calls: held.splice(0, held.length) });
      watchOn();
      return () => {
        if (deliver !== send) return;
        deliver = null;
        watched = false;
        settle();
      };
    },
    recent: () => [...kept],
    subscribe: (l) => {
      listeners.add(l);
      watchOn();
      return {
        off: () => {
          listeners.delete(l);
          if (listeners.size > 0) return;
          settle();
          if (deliver !== null && watched) deliver({ t: 'watch', on: false });
          watched = false;
        },
        ready: replay?.done ?? Promise.resolve(),
      };
    },
    lease: watchOn,
    daemonSeenAt: () => seenAt,
    daemonWire: () => daemonWire,
    heard: () => {
      seenAt = now();
    },
  };
};
