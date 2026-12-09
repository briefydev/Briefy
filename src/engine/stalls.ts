// The stall detector (2026-09-16): always on, nothing on the hot path but a subtraction, and one line in
// `<home>/client.log` the moment the client stops keeping time. The owner's report was "sometimes it's stopped,
// not scrolling, it's very difficult to use", and the honest answer was that nobody could say what had stopped —
// the paint, the loop, or a call to the daemon — because nothing measured any of them while a person was using
// it (R21: measure, never guess). Three clocks run here, each against a ceiling in `UI`:
//
//  · **lag** — a tick every `SAMPLE_MS`; the distance it lands from where it was due is how long something
//    ran without yielding. A frame, a parse, a synchronous write to a slow terminal: all of them show here.
//  · **input → paint** — from an input's bytes arriving to the frame for it going out. Every input schedules a
//    paint (`loop.ts settle`), so the first paint after an input is that input's answer, and the oldest input
//    still waiting is the one a person has been waiting on. A paint with nothing to write answers it too: the
//    screen already says what the input asked (task row 62 — 6,564 of the owner's 6,960 lines were mouse moves
//    held open for the next unrelated frame, p50 125 ms, which is the living tick and not a wait).
//  · **rpc** — every call to the daemon, from the write to the answer. Nothing on the key path awaits one (R1),
//    so a slow call never stalls a keystroke — but a pane that waits on `task.hunks` is still a pane that waits,
//    and the line says which call and how long.
//
// Every line carries the same context — the last input and its age, every call still pending with its wait, and
// how the last frame's time went (plan, paint, write) — so one pasted line says where the time went. The daemon
// side of the same idea is in `harness/serve.ts` (`HOST.handlerMs`, `HOST.fanOutMs`), writing to `daemon.log`.
import { UI } from '../core/budgets.js';
import { driftSampler, SAMPLE_MS } from '../core/drift.js';
import { heldBy, type HeldBy } from '../core/held-by.js';
import { logClient, stallLine, type Stall } from '../core/stalls.js';
import type { Client } from '../ui/client.js';
import type { Input } from './input.js';

/** How often the loop's drift is sampled: the one period both processes are read at (`core/drift.ts`). */
export const LAG_SAMPLE_MS = SAMPLE_MS;

type Frame = Stall['frame'];
const NO_FRAME: Frame = { plan: 0, paint: 0, write: 0 };

/** A call whose answer is not what the screen waits on: `turn.run` returns when the whole reply has streamed,
 *  and every word of it reached the conversation off the bus long before — its length is the model's, and
 *  `turn.done` already carries it. Timing it would put a line in the log for every question ever asked, and a
 *  log that says "stall" on every turn is a log nobody reads (measured 2026-09-16: 1690 ms for one hello). */
const STREAMED: ReadonlySet<string> = new Set(['turn.run']);

export type StallWatch = {
  /** One tick of the lag sampler: the loop runs it every `LAG_SAMPLE_MS`. */
  readonly tick: () => void;
  /** An input arrived now: `key "x"`, `mouse`, `paste 12 chars`. */
  readonly input: (what: string) => void;
  /** A frame went out now, and this is how its time was spent. */
  readonly painted: (frame: Frame) => void;
  /** A paint ran now and found nothing to write (`paint.ts answered`): what waited is answered, and only a wait
   *  the loop itself made — past the budget before the paint even ran — is a stall. */
  readonly answered: () => void;
  /** A call to the daemon began now; the function returned marks its answer. */
  readonly rpc: (method: string) => () => void;
  /** How long since the last input, in milliseconds; forever where none has come. */
  readonly quietFor: () => number;
};

type Pending = { readonly method: string; readonly at: number };
type Arrived = { readonly what: string; readonly at: number };

/** `held` names the code a lag was held by (`core/held-by.ts`), read on the lag's own tick; without it a lag names none. */
export const createStallWatch = (o: { readonly say: (s: Stall) => void; readonly now?: () => number; readonly held?: HeldBy }): StallWatch => {
  const now = o.now ?? Date.now;
  let last: Arrived | null = null;
  /** The oldest input no frame has answered yet. */
  let waiting: Arrived | null = null;
  let frame: Frame = NO_FRAME;
  const pending = new Set<Pending>();
  const context = (at: number): Pick<Stall, 'input' | 'pending' | 'frame'> => ({
    input: last === null ? '' : `${last.what} ${String(Math.round(at - last.at))}ms ago`,
    pending: [...pending].map((p) => `${p.method} ${String(Math.round(at - p.at))}ms`),
    frame,
  });
  const say = (kind: string, ms: number, at: number): void => {
    o.say({ kind, ms, ...context(at) });
  };
  /** A paint closes the oldest input still waiting, with a frame or without one; the line keeps the last frame's
   *  times, which is what it says it carries. */
  const close = (): void => {
    const at = now();
    if (waiting !== null && at - waiting.at > UI.inputPaintMs) say('input→paint', at - waiting.at, at);
    waiting = null;
  };
  const lag = driftSampler({ every: LAG_SAMPLE_MS, ceiling: UI.lagMs, now, say: (ms) => { o.say({ kind: 'lag', ms, ...context(now()), ...(o.held === undefined ? {} : { by: o.held.named() }) }); } });
  return {
    tick: () => {
      o.held?.tick();
      lag.tick();
    },
    input: (what) => {
      last = { what, at: now() };
      waiting ??= last;
    },
    painted: (f) => {
      frame = f;
      close();
    },
    answered: close,
    quietFor: () => (last === null ? Number.POSITIVE_INFINITY : now() - last.at),
    rpc: (method) => {
      const call: Pending = { method, at: now() };
      pending.add(call);
      return () => {
        pending.delete(call);
        const at = now();
        if (!STREAMED.has(method) && at - call.at > UI.rpcMs) say(`rpc ${method}`, at - call.at, at);
      };
    },
  };
};

/** An input as a stall line names it: the key by its name or its bytes (a control byte shows as its escape),
 *  every other kind by what it is — the words a person reads next to "245ms ago". */
export const inputWord = (i: Input): string => {
  switch (i.kind) {
    case 'key':
      return `key ${JSON.stringify(i.named === '' ? i.input : i.named)}`;
    case 'mouse':
      return 'mouse';
    case 'paste':
      return `paste ${String(i.text.length)} chars`;
    case 'focus':
      return i.focused ? 'focus in' : 'focus out';
    case 'reply':
      return 'terminal reply';
  }
};

/** The daemon's socket, with every call timed through the watch: what the answer is never changes, only that
 *  the wait is measured. Wrapped once, in `runClient`, so the effects, the switch and the launcher's own calls
 *  are all counted without any of them knowing (R7). */
export const timedClient = (client: Client, watch: Pick<StallWatch, 'rpc'>): Client => ({
  ...client,
  call: (method, params) => {
    const done = watch.rpc(method);
    return client.call(method, params).then((r) => {
      done();
      return r;
    });
  },
});

/** A stall, as one line in `client.log` (`core/stalls.ts logClient`). */
const logStall = (s: Stall): void => {
  logClient(stallLine(Date.now(), s));
};

/** The client's own watch: every stall a line in `client.log`, each lag with the code that held it. */
export const clientStallWatch = (): StallWatch => createStallWatch({ say: logStall, held: heldBy() });
