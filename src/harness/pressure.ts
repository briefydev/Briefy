// Where the three pressures on a worker start come from on a running daemon (`core/pressure.ts` is the arithmetic):
// the plan's windows, as every session the daemon runs hears them (`worker.quota`, the same bus `harness/quota.ts`
// backs off on), the streams a vendor closed (`task.alert` `dropped`, a login's own concurrency), and this machine's own
// free memory, read on a clock — its load shrinks only the cores measured workers book (`cpuBudget`). One per daemon, beside the one
// semaphore it slows, because the plan and the machine are the daemon's and not one repo's (§13).
//
// **It slows starts and nothing else.** It never picks an adapter or a billing path — a held task starts on the one
// `assign.ts` ranks for it when it starts, exactly as an unheld one does — never stops a running worker, and never
// stands in front of an owner's answer, which takes no slot at all. It does *read* where a start is placed, because a
// plan's window slows only a start placed on that plan (S213): a start the caller says is billed to a key is held by
// the machine and the day's dollars, never by a plan it does not use.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { cpus, loadavg, platform } from 'node:os';
import { PRESSURE } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { admission, cpuBudget, loginCap, memoryBudget, type Admission, type Drop, type Load, type QuotaReading, type Start } from '../core/pressure.js';
import { attempt, tryCatch } from '../core/result.js';
import { execOff } from '../workers/spawn-off.js';

export type Pressure = {
  /** The cap a start meets now, given the owner's number with the machine's ceiling applied, for the start as placed
   *  (`core/pressure.ts Start`) — every plan's reading when its placement is not known. */
  readonly admission: (cap: number, start?: Start) => Admission;
  /** The sessions the login a start is placed on holds at once, and its row's words (`core/pressure.ts loginCap`). */
  readonly login: (start?: Start) => Admission | null;
  /** The bytes every start on this machine may hold between them now, out of `ceiling` (`core/pressure.ts memoryBudget`):
   *  null where no memory is read, and memory then holds nothing back. */
  readonly budget: (ceiling: number) => number | null;
  /** The worker cores left under the machine's load, booked at each adapter's measured CPU. */
  readonly cpuBudget: (ceiling: number) => number;
  /** `eased` is asked whenever a pressure may have moved — every plan signal heard, and every `everyMs` — so a cap
   *  that rose starts its waiters (`Semaphore.admit`). Answers the stop. */
  readonly watch: (eased: () => void, everyMs?: number) => () => void;
  /** **A restart waiting on its safe point holds every new start** (S107): no slot while `why` says something, and a
   *  queued row names it. Never lifted — the daemon that holds it is on its way out, within the update's deadline
   *  (`safe-update.ts`, scale step 4; with `scale.rollingUpdate` off it waits for its safe point, however long). */
  readonly hold: (why: () => string) => void;
};

/** This host's one-minute load and its cores. */
export const machineLoad = (): Load => ({ avg: loadavg()[0] ?? 0, cores: cpus().length });

/** A machine stated rather than read — a test's, an eval's — carries no load unless it says one. */
export const CALM_LOAD: Load = { avg: 0, cores: 1 };

const PERCENT = 100;
/** `sysctl` answers in milliseconds; past this the reading is dropped rather than the daemon held. */
const SYSCTL_MS = 1000;

/** `sysctl -n kern.memorystatus_level`: the share of memory macOS calls free, as a whole percent — the number
 *  `memory_pressure` prints as "System-wide memory free percentage" (45 on the owner's Mac, S196). */
export const freeOfSysctl = (out: string): number | null => {
  const said = out.trim();
  const n = Number(said);
  return /^\d{1,3}$/u.test(said) && n <= PERCENT ? n / PERCENT : null;
};

/** `/proc/meminfo`: what Linux can still hand out without swapping, `MemAvailable`, over `MemTotal`. */
export const freeOfMeminfo = (text: string): number | null => {
  const kb = (name: string): number => Number(new RegExp(String.raw`^${name}:\s+(\d+)\s+kB$`, 'mu').exec(text)?.[1] ?? Number.NaN);
  const available = kb('MemAvailable');
  const total = kb('MemTotal');
  return Number.isFinite(available) && Number.isFinite(total) && total > 0 ? Math.min(1, available / total) : null;
};

/** This host's free memory as the OS counts it. **Never `os.freemem()`** (`core/limits.ts RAM_SHARE` says why): on macOS
 *  it reads the cache the OS would give back as used. null on a platform with no reading, or a read that failed. */
const readFree = (): number | null => {
  const os = platform();
  if (os === 'darwin') {
    const out = attempt(() => execFileSync('sysctl', ['-n', 'kern.memorystatus_level'], { encoding: 'utf8', timeout: SYSCTL_MS, stdio: ['ignore', 'pipe', 'ignore'] }));
    return out.ok ? freeOfSysctl(out.value) : null;
  }
  if (os !== 'linux') return null;
  const info = attempt(() => readFileSync('/proc/meminfo', 'utf8'));
  return info.ok ? freeOfMeminfo(info.value) : null;
};

/** The same reading off the daemon's loop: `sysctl` on the process thread (`workers/spawn-off.ts`), `/proc` read async. */
const readFreeOff = async (): Promise<number | null> => {
  const os = platform();
  if (os === 'darwin') {
    const out = await tryCatch(() => execOff('sysctl', ['-n', 'kern.memorystatus_level'], { timeout: SYSCTL_MS }));
    return out.ok ? freeOfSysctl(out.value.stdout) : null;
  }
  if (os !== 'linux') return null;
  const info = await tryCatch(() => readFile('/proc/meminfo', 'utf8'));
  return info.ok ? freeOfMeminfo(info.value) : null;
};

/** `first` once, then `again` off the loop at most once every `everyMs`, its newest answer what is asked meanwhile: the
 *  `sysctl` each read made held the daemon's loop under load (E171, 2026-10-28: 10% of a 794 ms hold). One at a time. */
export const sampledOff = <T>(first: () => T, again: () => Promise<T>, everyMs: number, now: () => number = Date.now): (() => T) => {
  let last: { readonly at: number; readonly value: T } | null = null;
  let reading = false;
  return () => {
    const at = now();
    if (last === null) last = { at, value: first() };
    else if (at - last.at >= everyMs && !reading) {
      reading = true;
      void again().then((value) => { last = { at: now(), value }; }, () => undefined).finally(() => { reading = false; });
    }
    return last.value;
  };
};

/** This host's free memory, read on the queue's own clock (S196). */
export const machineMemory: () => number | null = sampledOff(readFree, readFreeOff, PRESSURE.sampleMs);

/** A machine stated rather than read carries no memory reading, so memory never presses on it. */
const UNREAD = (): null => null;

export const createPressure = (o: { readonly bus: EventBus; readonly load?: () => Load; readonly memory?: () => number | null; readonly now?: () => number }): Pressure => {
  const load = o.load ?? machineLoad;
  const memory = o.memory ?? UNREAD;
  const now = o.now ?? Date.now;
  /** The newest reading of each window of each plan: a plan says its five hours and its week apart. */
  const heard = new Map<string, QuotaReading>();
  /** The drops still inside their hold: a lower cap needs no asking, and the clock's ask lifts it (`watch`). */
  let drops: readonly Drop[] = [];
  const easers = new Set<() => void>();
  let held = (): string => '';
  o.bus.subscribe((e) => {
    if (e.type === 'task.alert' && e.dropped !== undefined) drops = [...drops.filter((d) => now() - d.heardAt < PRESSURE.drops.holdMs), { adapter: e.dropped, taskId: e.taskId, heardAt: now() }];
    if (e.type !== 'worker.quota') return;
    heard.set(`${e.adapter} ${e.window}`, { adapter: e.adapter, status: e.status, utilization: e.utilization, resetsAt: e.resetsAt, window: e.window, heardAt: now() });
    for (const eased of [...easers]) eased();
  });
  return {
    admission: (cap, start) => {
      const why = held();
      return why === '' ? admission(cap, { quota: [...heard.values()], memory: memory(), now: now(), drops }, start) : { cap: 0, why };
    },
    login: loginCap,
    budget: (ceiling) => memoryBudget(ceiling, memory()),
    cpuBudget: (ceiling) => cpuBudget(ceiling, load()),
    hold: (why) => {
      held = why;
    },
    watch: (eased, everyMs = PRESSURE.sampleMs) => {
      easers.add(eased);
      const timer = setInterval(eased, everyMs);
      // A clock that keeps nothing alive: a daemon that is closing is not held open by a load reading.
      timer.unref();
      return () => {
        easers.delete(eased);
        clearInterval(timer);
      };
    },
  };
};
