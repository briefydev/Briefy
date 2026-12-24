// A look at folders of yours that may lie on a disk that never answers, a stuck mount. It is waited for only so long, by a
// worker's start and the daemon's, and what was last found stands until one ends.
import { spawn } from 'node:child_process';
import { YOUR_FOLDERS_LOOKS, YOUR_FOLDERS_MS } from '../core/budgets.js';
import { log } from '../core/log.js';
import { within } from '../core/time.js';

export type BoundedLook<T> = {
  /** Looks, or joins the look still going on at `home`. One past the limit may never end, though its folder is back: once
   *  the folders answer again, a new one is begun beside it. `reach`: those folders as `find` is asked, no deeper than
   *  what lies in them, so a large folder that answers is not taken for a stuck one. */
  readonly look: (home: string, begin: () => Promise<T>, reach: () => readonly string[]) => Promise<void>;
  /** What was last found there: the disk is not asked. */
  readonly last: (home: string) => T | undefined;
  /** Whether the last look there has yet to answer. */
  readonly late: (home: string) => boolean;
  /** What a worker and its task are told while it is late, '' where it is not. */
  readonly said: (home: string) => string;
};

/** Whether the folders answer, asked by a process that is ended at the limit: a call of the daemon's own that never
 *  returns holds one of the few threads that every file it reads needs. */
const answers = (reach: readonly string[]): Promise<boolean> =>
  new Promise((resolve) => {
    const child = spawn('find', reach, { stdio: 'ignore', timeout: YOUR_FOLDERS_MS, killSignal: 'SIGKILL' });
    child.once('error', () => { resolve(false); });
    child.once('close', (_code, signal) => { resolve(signal === null); });
  });

type Going = { readonly nth: number; readonly since: number; readonly ended: Promise<void> };
/** One home's looks: those that have not ended, the newest last, and what the newest that did end found (`taken`). */
type Looks<T> = { going: readonly Going[]; begun: number; taken: number; last: T | undefined; late: boolean; asked: Promise<boolean> | null };

const begunAt = <T>(h: Looks<T>, begin: () => Promise<T>): Promise<void> => {
  h.begun += 1;
  const nth = h.begun;
  const ended = begin()
    .then((found) => { if (nth > h.taken) { h.taken = nth; h.last = found; h.late = false; } })
    .finally(() => { h.going = h.going.filter((g) => g.nth !== nth); });
  h.going = [...h.going, { nth, since: performance.now(), ended }];
  return ended;
};

/** Whether another may begin beside `newest`: it outlived the limit, few enough are left waiting, and the folders answer,
 *  asked by one process at a time. One already asking may have begun before they were back, so its no is asked again. */
const mayBegin = async <T>(h: Looks<T>, newest: Going, reach: () => readonly string[]): Promise<boolean> => {
  if (performance.now() - newest.since < YOUR_FOLDERS_MS || h.going.length >= YOUR_FOLDERS_LOOKS) return false;
  const joined = h.asked !== null;
  const ask = (): Promise<boolean> => (h.asked ??= answers(reach()).finally(() => { h.asked = null; }));
  return (await ask()) || (joined && await ask());
};

/** `what` is looked at, and what workers start with meanwhile, as the log says a look that did not answer in time; `told`
 *  is what they are told of it. */
export const boundedLook = <T>(what: string, meanwhile: (last: T | undefined) => string, told: string): BoundedLook<T> => {
  const homes = new Map<string, Looks<T>>();
  const at = (home: string): Looks<T> => {
    const h = homes.get(home) ?? { going: [], begun: 0, taken: 0, last: undefined, late: false, asked: null };
    homes.set(home, h);
    return h;
  };
  const looked = async (h: Looks<T>, begin: () => Promise<T>, reach: () => readonly string[]): Promise<true> => {
    const newest = h.going.at(-1);
    // Of all who asked, the first begins and the rest join it, so the newest is read again in the step that begins. One
    // that ended meanwhile is the answer: none is going then.
    const begins = newest === undefined || (await mayBegin(h, newest, reach) && h.going.at(-1) === newest);
    await (begins ? begunAt(h, begin) : h.going.at(-1)?.ended);
    return true;
  };
  return {
    look: async (home, begin, reach) => {
      const h = at(home);
      if ((await within(looked(h, begin, reach), YOUR_FOLDERS_MS)) !== null) return;
      h.late = true;
      log(`${what} did not answer in ${String(YOUR_FOLDERS_MS)} ms: workers start ${meanwhile(h.last)} until it does`);
    },
    last: (home) => homes.get(home)?.last,
    late: (home) => homes.get(home)?.late === true,
    said: (home) => (homes.get(home)?.late === true ? told : ''),
  };
};
