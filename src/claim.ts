// Which daemon owns a home: the one holding the home's lock. The kernel drops that lock when its holder ends, so a
// killed daemon leaves nothing stale to reason about, and two starters can never both pass. The pid file is written
// by the owner for people and for `stop`; nothing decides by it except the wait on a daemon too old to hold the lock.
import { readFile } from 'node:fs/promises';
import { lockAlone, type HeldLock } from './core/flock.js';
import { writeOwnerOnly } from './core/paths.js';
import { sleep } from './core/time.js';

const POLL_MS = 100;
const MS_PER_S = 1000;

export type Claim = {
  readonly lock: string;
  readonly pid: string;
  /** How long a starter waits on a daemon that neither answers nor goes: one closing its work, or one still booting. */
  readonly waitMs: number;
  /** Whether a daemon answers on the home's socket. */
  readonly answers: () => Promise<boolean>;
  /** A daemon of this home still working its checkouts, whatever else says; null where none is. */
  readonly working: () => Promise<number | null>;
  /** Whether `pid` is a living daemon of ours other than this process. */
  readonly daemon: (pid: number) => boolean;
  readonly log: (line: string) => void;
};

/** Waits until `gone` says the other daemon left (true), or one answers on the socket and is the daemon (false). */
const handedOver = async (c: Claim, gone: () => Promise<boolean>, holds: string): Promise<boolean> => {
  for (let waited = 0; waited < c.waitMs; waited += POLL_MS) {
    if (await c.answers()) return false;
    if (await gone()) return true;
    await sleep(POLL_MS);
  }
  c.log(`another daemon holds ${holds} and has not answered or gone in ${String(c.waitMs / MS_PER_S)} s`);
  return false;
};

const named = async (file: string): Promise<number> => Number((await readFile(file, 'utf8').catch(() => '0')).trim());

/** The home's lock, taken now or once its holder is gone; null where a daemon answered first or the holder stayed.
 *  A machine that cannot lock says so once and goes on: its socket is then the only word, as it was. */
const locked = async (c: Claim): Promise<HeldLock | 'unlockable' | null> => {
  let held: HeldLock | 'unlockable' | null = null;
  const take = async (): Promise<boolean> => {
    const taken = await lockAlone(c.lock);
    if (!taken.ok) c.log(`${taken.error}: nothing but the socket keeps a second daemon from this home`);
    held = taken.ok ? taken.value : 'unlockable';
    return held !== null;
  };
  if (await take()) return held;
  return (await handedOver(c, take, c.lock)) ? held : null;
};

/** The home claimed for this process, as one step the kernel decides: the lock it now holds for its whole life, or
 *  null where another daemon is the one. */
export const claimHome = async (c: Claim): Promise<HeldLock | null> => {
  const working = await c.working();
  if (working !== null) return (await handedOver(c, () => Promise.resolve(!c.daemon(working)), 'its checkouts')) ? claimHome(c) : null;
  const held = await locked(c);
  if (held === null) return null;
  const lock: HeldLock = held === 'unlockable' ? { release: () => Promise.resolve() } : held;
  // A daemon from before the lock holds only the pid file: it is waited on the same way, by the one starter that
  // holds the lock, so the file is never read and written by two.
  const before = await named(c.pid);
  if (c.daemon(before) && !(await handedOver(c, () => Promise.resolve(!c.daemon(before)), c.pid))) {
    await lock.release();
    return null;
  }
  await writeOwnerOnly(c.pid, String(process.pid));
  return lock;
};
