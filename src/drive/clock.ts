// The clock on a goal's line (T49): `· 6.2 s (model 4.1 · browser 2.1) · 38 calls` — how much of a goal's time
// was the model's turns, how much the hands' calls (named for the hands: a page's `browser`, a phone's
// `device`), and how many times the wire was crossed. The seconds are the driver's own (from the first planner call to done; the page load and the first look before it are not on the
// clock, as jev counts it), so the model and the browser fit inside them and what is left is the driver's own
// work. Counted here, said once: `drive.ts` wraps the two model doors and the hands in these on the way into the
// driver, and the hands count their wire calls — one per message on the backend (`browser/execute.ts`), one per
// call to the device (`device/hands.ts`).
import type { DriveOnce } from './worker.js';
import { plural } from '../core/words.js';
import type { ActingHands, Hands } from './hands.js';
import type { GoalTalk } from './talk.js';

/** What a goal's clock says: the model's milliseconds, the hands', and the wire calls the goal made. */
export type Clock = { readonly modelMs: number; readonly handsMs: number; readonly calls: number };

export const NO_CLOCK: Clock = { modelMs: 0, handsMs: 0, calls: 0 };

/** A stopwatch that runs while a call it is handed is awaited, and adds it up. */
type Stopwatch = { readonly timed: <T>(run: () => Promise<T>) => Promise<T>; readonly ms: () => number };

const stopwatch = (): Stopwatch => {
  let total = 0;
  return {
    timed: async (run) => {
      const began = Date.now();
      try {
        return await run();
      } finally {
        total += Date.now() - began;
      }
    },
    ms: () => total,
  };
};

/** The goal's clock, started: the model doors and the hands wrapped so every await is on it, and read at the end. */
export type GoalClock = {
  /** The same for a goal held as one conversation. */
  readonly talk: <A>(t: GoalTalk<A>) => GoalTalk<A>;
  readonly acting: (h: ActingHands) => ActingHands;
  readonly model: (once: DriveOnce) => DriveOnce; readonly hands: (h: Hands) => Hands; readonly read: () => Clock };

export const goalClock = (): GoalClock => {
  const model = stopwatch();
  const browser = stopwatch();
  let made = (): number => 0;
  return {
    model: (once) => (...args) => model.timed(() => once(...args)),
    hands: (h) => {
      const from = h.calls?.() ?? 0;
      made = () => (h.calls?.() ?? 0) - from;
      const named = h.named;
      return { ...h, navigate: (url) => browser.timed(() => h.navigate(url)), look: () => browser.timed(() => h.look()), run: (steps, basis) => browser.timed(() => h.run(steps, basis)), ...(named === undefined ? {} : { named: (look) => browser.timed(() => named(look)) }) };
    },
    talk: (t) => ({ ...t, say: (said, ms) => model.timed(() => t.say(said, ms)) }),
    acting: (h) => {
      const from = h.calls?.() ?? 0;
      made = () => (h.calls?.() ?? 0) - from;
      return { ...h, act: (steps, basis) => browser.timed(() => h.act(steps, basis)), look: (o) => browser.timed(() => h.look(o)) };
    },
    read: () => ({ modelMs: model.ms(), handsMs: browser.ms(), calls: made() }),
  };
};

/** Every method of `o` counted as one call, for a wire that is an object of calls — the phone's platform, whose
 *  every method is one call to the device. */
export const countedCalls = <T extends object>(o: T, tick: () => void): T =>
  new Proxy(o, {
    get: (target, key, receiver) => {
      const v: unknown = Reflect.get(target, key, receiver);
      return typeof v === 'function'
        ? (...args: unknown[]): unknown => {
            tick();
            return Reflect.apply(v, target, args);
          }
        : v;
    },
  });

const MS_PER_S = 1000;
const DIGITS = 1;
const s = (ms: number): string => (ms / MS_PER_S).toFixed(DIGITS);

/** The clock as the line says it: `6.2 s (model 4.1 · browser 2.1) · 38 calls` — the hands' share under their own
 *  name; a terminal's time was called the browser's (2026-09-24). */
export const clockSaid = (ms: number, c: Clock, hands = 'browser'): string => `${s(ms)} s (model ${s(c.modelMs)} · ${hands} ${s(c.handsMs)}) · ${plural(c.calls, 'call')}`;
