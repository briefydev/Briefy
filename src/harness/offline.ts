// **A task that lost the network waits for it, then carries on by itself** (the owner, 2026-09-25: "it should work
// automatically when internet is back"). A leg that met no answer from its vendor (`core/fault.ts Cause`) is not the
// worker's failure: the row says the task is offline and since when, the vendor's API is asked every few seconds,
// and when it answers the same session is told to carry on — the goal never closes on it and nobody types `/resume`.
// Nothing is asked while the network works: this runs only after a leg that already failed on one.
import { stopWords } from '../core/words.js';
import { err, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { Cause } from '../core/fault.js';
import { reachable } from '../workers/reach.js';
import { waiting, type TaskRunnerOptions } from './legs.js';

export const BACK_ONLINE = 'The network dropped in the middle of your turn and is back now. Carry on from where you were — the work in this checkout is as you left it.';

export type Net = { readonly probe: (adapter: string) => Promise<boolean>; readonly everyMs: number };

const EVERY_MS = 5_000;
/** One ask per adapter at a time, whatever number of tasks wait on it. */
const inFlight = new Map<string, Promise<boolean>>();
const shared = (adapter: string): Promise<boolean> => {
  const now = inFlight.get(adapter) ?? reachable(adapter).finally(() => inFlight.delete(adapter));
  inFlight.set(adapter, now);
  return now;
};
export const NET: Net = { probe: shared, everyMs: EVERY_MS };

/** An error that said "offline" while the API answered at once, this many times in a row, is not the network. */
const BLIPS = 2;
const TIME_CHARS = 5;
/** By repo and task: two repos each have a task #5. */
const blips = new Map<string, number>();

const clock = (at: number): string => new Date(at).toTimeString().slice(0, TIME_CHARS);

type Riding = { readonly taskId: string; readonly lease: { readonly adapter: string } };
type Ridden<P> = { readonly next: { readonly p: P; readonly input: string } } | { readonly outcome: Result<never, string> };

/** The API asked until it answers: whether it was ever down — or the kill that came while it was. */
const waitedOut = async (o: TaskRunnerOptions, p: Riding, killed: () => string | undefined): Promise<boolean | string> => {
  const net = o.net ?? NET;
  let down = false;
  for (const since = Date.now(); !(await net.probe(p.lease.adapter)); down = true) {
    if (!down) waiting(o, p.taskId, `offline since ${clock(since)} — carries on by itself when the internet is back`);
    await sleep(net.everyMs);
    const kill = killed();
    if (kill !== undefined) return kill;
  }
  return down;
};

/** Waited out: the same session carries on; stopped while it waited: the kill; not the network (null): the leg's
 *  failure stands. */
export const rideOut = async <P extends Riding>(o: TaskRunnerOptions, p: P, x: { readonly cause: Cause | undefined; readonly killed: () => string | undefined }): Promise<Ridden<P> | null> => {
  if (x.cause?.kind !== 'offline') return null;
  const down = await waitedOut(o, p, x.killed);
  if (typeof down === 'string') return { outcome: err(stopWords(down, `killed by you: ${down}`)) };
  const key = `${o.repo}#${p.taskId}`;
  const blipped = down ? 0 : (blips.get(key) ?? 0) + 1;
  blips.set(key, blipped);
  if (blipped > BLIPS) return null;
  waiting(o, p.taskId, down ? 'online again — carrying on' : 'the network blinked — carrying on');
  return { next: { p, input: BACK_ONLINE } };
};
