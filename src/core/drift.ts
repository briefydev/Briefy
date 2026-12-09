// One clock, two processes (2026-09-16): a tick due every `every` milliseconds, and the distance it lands from
// where it was due is how long the event loop ran something without yielding — a frame, a parse, a synchronous
// spawn, a write to a slow terminal. The client's stall detector (`engine/stalls.ts`) and the daemon's own loop
// watch (`harness/serve.ts`) both read the loop this way, so the number means the same thing in `client.log`
// and in `daemon.log`. The first tick sets the reference and says nothing: there is no "due" before it.
/** How often either loop is sampled. Twenty ticks a second cost microseconds and see any hold longer than the
 *  ceilings whole (`UI.lagMs`, `HOST.fanOutMs`); a coarser tick would miss a hold that fell between two of them. */
export const SAMPLE_MS = 50;

export type Drift = {
  /** Run on every tick; says the drift, in milliseconds, when it is past the ceiling. */
  readonly tick: () => void;
};

/** `say` hears the drift and the whole span since the tick before, so a reader of the hold can measure something
 *  else (the daemon's CPU time) across exactly the same stretch. */
export const driftSampler = (o: { readonly every: number; readonly ceiling: number; readonly say: (ms: number, span: number) => void; readonly now?: () => number }): Drift => {
  const now = o.now ?? Date.now;
  let due: number | null = null;
  return {
    tick: () => {
      const at = now();
      if (due !== null && at - due > o.ceiling) o.say(at - due, at - due + o.every);
      due = at + o.every;
    },
  };
};

// **What the loop was doing** (S157, 2026-10-17: holds up to 105.6 s with nothing to say whose they were). The work a
// hold can be blamed on — an RPC, a look on a timer, an event's listeners — marks itself here while it runs, and the
// loop watch reads it on the tick it already makes: no timer of its own. A hold began inside something in flight at
// the tick before it, or inside something begun since, so those two together are what the line names.
const inFlight = new Map<number, string>();
const begunSince = new Set<string>();
let atLastTick: readonly string[] = [];
let marks = 0;

/** Marks `what` as running until the returned end is called. */
export const begin = (what: string): (() => void) => {
  marks += 1;
  const mark = marks;
  inFlight.set(mark, what);
  begunSince.add(what);
  return () => {
    inFlight.delete(mark);
  };
};

/** What ran since the tick before — in flight at it, or begun after it — each named once; the window starts again. */
export const ranSince = (): readonly string[] => {
  const ran = [...new Set([...atLastTick, ...begunSince])];
  atLastTick = [...inFlight.values()];
  begunSince.clear();
  return ran;
};
