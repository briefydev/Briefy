// Where the six limits actually come from on a running daemon (P14). `core/limits.ts` owns the shape and the
// arithmetic; this owns the **sources**, and there are four of them:
//
//   1. the defaults in `core/budgets.ts`;
//   2. `limits` in `~/.briefy/config.json` — the daemon's own, live, so a number changed there is in force from
//      the next spawn without a restart;
//   3. the owner's settings (`core/setting.ts`), live for the same reason;
//   4. `limits` in a repo's committed `.briefy.json`, which wins where it speaks.
//
// **Money is the settings' (`/budget`).** The **goal's** dollars are enforced by the floors (`floors.ts goalCeiling`),
// so this only *reports* that number. The **day** may be set in the config file, and the owner's setting sets it over
// that file, up or down.
//
// Two of the fields are the **daemon's** and a repo may not raise them: `workers` is the limit across every
// repo it serves (§13), and `queued` the most starts its one queue holds. A repo that writes `workers` is read as
// speaking about itself — it becomes its own `here` — rather than raising a ceiling that is not its to raise. The
// day's money it may lower and never raise (`core/limits.ts resolveLimits`).
import { cpus, totalmem } from 'node:os';
import { coresCounted, coresIn, holdsNote, machineBytes, machineCores, machineHolds, resolveLimits, START_CORES, startBytes, type Count, type LimitName, type LimitPatch, type Limits, type Machine } from '../core/limits.js';
import type { Admission, Start } from '../core/pressure.js';
import type { Places, SlotCaps } from '../core/semaphore.js';
import { goalCeiling } from './floors.js';
import { countsSet, settingIn } from '../core/setting.js';

/** Every limit as it stands, with the one thing a number alone cannot say: what was asked for, and what this
 *  machine will actually hold (the addendum). */
type LimitView = { readonly limits: Limits; readonly asked: number; readonly holds: number; readonly note: string; /** What the owner's settings set — read back on `/status`. */ readonly settings: LimitPatch };

/** What `/status` is asked for, and what the bar's right side needs (P14): the live queue, the limits behind it, the
 *  one line a shut vendor window is worth, and why fewer run than the limit (`slowed`: `plan 96% used`, or ''). */
export type FleetStatus = {
  readonly wip: Places;
  /** The review places, counted apart from the workers' (`core/semaphore.ts Lane`). */ readonly reviews: Places;
  readonly view: LimitView;
  /** `quota: waiting 4 min`, or '' — the ordinary case. */
  readonly quota: string;
  readonly slowed?: string;
};

export type Fleet = {
  /** This repo's limits — '' for the daemon's own, which is what a bare folder and the semaphore's global cap read. */
  readonly of: (repo: string) => Limits;
  readonly view: (repo: string) => LimitView;
  /** A repo attached: what its checkout declared joins the fold from now on. */
  readonly attach: (repo: string, declared: LimitPatch) => void;
  /** What the WIP semaphore asks at every decision (`core/semaphore.ts`): the daemon's cap under the plan's pace when it
   *  presses (`core/pressure.ts`) — only for a start placed on that plan; the machine's load cuts no count. */
  readonly caps: SlotCaps;
  /** Why a start placed as `start` is slowed right now — `plan 82% used, memory 12% free` — or '' when nothing presses it. */
  readonly slowed: (start?: Start) => string;
  /** How many workers this machine holds at once, with no repo's limits read: what a queued row names (P14). */
  readonly holds: () => number;
  /** A booted spare of this adapter weighs this much here (P15): the ceiling divides by the heaviest one weighed. */
  readonly weigh: (adapter: string, bytes: number) => void;
  /** CPU spent by this adapter's running worker processes, in cores, sampled by the existing CPU watch. */
  readonly weighCpu: (adapter: string, cores: number) => void;
  /** A heavy check's whole process tree peaked at this many bytes here (`check-lane.ts`): the lane books the
   *  heaviest of the last few weighed while a check runs. */
  readonly weighCheck: (bytes: number) => void;
  /** The heaviest of the last few checks weighed here, or null before any has been. */
  readonly checkBytes: () => number | null;
};

/** The fields a repo may not raise for the whole daemon. `workers` is **read as its own cap** rather than dropped:
 *  "at most 3 workers" written in a repo plainly means three here, and silently ignoring it would be a limit
 *  the owner wrote and nothing kept. `queued` bounds the one queue every repo's starts wait in, and a repo has no
 *  queue of its own to read it as, so only the daemon's config sets it: `of(repo)` reads the bound that holds. */
const DAEMONS: readonly LimitName[] = ['workers', 'queued'];

const repoScoped = (p: LimitPatch): LimitPatch => {
  const rest: LimitPatch = Object.fromEntries(Object.entries(p).filter(([name]) => !DAEMONS.some((d) => d === name)));
  return { ...rest, ...(p.workers === undefined ? {} : { here: rest.here ?? p.workers }) };
};

const thisMachine = (): Machine => ({ totalBytes: totalmem(), cores: cpus().length });

/** No pressure at all: the cap is the owner's number under the machine's ceiling, and nothing else. */
const UNPRESSED = (cap: number): Admission => ({ cap, why: '' });

/** How many of the latest checks weighed a check lane's booking reads the heaviest of. */
const RECENT_CHECKS = 10;

/** `pressure` slows starts by the plan's pace (`harness/pressure.ts`); it only ever lowers the
 *  daemon's cap, so `of`, `view` and `/status` still read the owner's own numbers. `budget`: the bytes free memory leaves of the machine's share
 *  (`harness/pressure.ts`); without it, memory holds nothing back. `login`: the sessions one login holds at once
 *  (`core/pressure.ts loginCap`); without it, a login holds as many as the daemon's cap. */
export const createFleet = (o: { readonly global: () => LimitPatch; readonly machine?: Machine; readonly pressure?: (cap: number, start?: Start) => Admission; readonly login?: (start?: Start) => Admission | null; readonly budget?: (ceiling: number) => number | null; readonly cpuBudget?: (ceiling: number) => number; /** How the count is made (`core/limits.ts Count`), read live: `scale.countFollowsMemory`. */ readonly count?: () => Count }): Fleet => {
  const pressed = o.pressure ?? UNPRESSED;
  const repos = new Map<string, LimitPatch>();
  const host = o.machine ?? thisMachine();
  const weights = new Map<string, number>();
  const cpu = new Map<string, number>();
  const cpuOf = (start?: Start): number | undefined => start === undefined ? undefined : cpu.get(start.adapter);
  // The heaviest adapter weighed, because a ceiling that is optimistic about memory is not a ceiling (P14).
  const heaviest = (): number | undefined => (weights.size === 0 ? undefined : Math.max(...weights.values()));
  const checks: number[] = [];
  const machineNow = (): Machine => {
    const workerBytes = heaviest();
    return { ...host, ...(workerBytes === undefined ? {} : { workerBytes }) };
  };
  const count = (): { readonly count: Count } => ({ count: o.count?.() ?? 'fixed' });
  /** Only this adapter's worker, else the heaviest weighed, else the measured constant.
   *  A waiting worker holds no check bytes; the check lane books those when it runs. */
  const costOf = (start?: Start): number => startBytes((start === undefined ? undefined : weights.get(start.adapter)) ?? heaviest());

  const of = (repo: string): Limits => {
    const folded = resolveLimits({ global: o.global(), repo: repoScoped(repos.get(repo) ?? {}), settings: countsSet(repo), machine: machineNow(), ...count() });
    // The day is the files' until the owner sets one with `/budget day`; the goal's dollars are the floors' own.
    return { ...folded, dayUsd: settingIn('dayUsd', repo)?.value ?? folded.dayUsd, goalUsd: goalCeiling(repo) };
  };
  return {
    of,
    view: (repo) => {
      const limits = of(repo);
      const asked = o.global().workers ?? limits.workers;
      const holds = machineHolds(machineNow(), count());
      return { limits, asked, holds, note: holdsNote(asked, holds), settings: countsSet(repo) };
    },
    attach: (repo, declared) => {
      repos.set(repo, declared);
    },
    caps: {
      all: (start) => pressed(of('').workers, start).cap,
      here: (group) => of(group).here,
      login: (start) => o.login?.(start)?.cap ?? Number.POSITIVE_INFINITY,
      queued: () => of('').queued,
      memory: { budget: () => o.budget?.(machineBytes(host)) ?? null, cost: costOf },
      // Load shrinks only a measured kind's cores: Briefy's own workers raise it, and it cuts no count (`core/pressure.ts`).
      cpu: { budget: (start, lane) => coresIn(lane, host, cpuOf(start) === undefined ? coresCounted(host, count().count) : o.cpuBudget?.(machineCores(host)) ?? null), cost: (start) => cpuOf(start) ?? START_CORES },
    },
    slowed: (start) => {
      const why = pressed(of('').workers, start).why;
      const cores = cpuOf(start);
      return [why, o.login?.(start)?.why ?? '', ...(cores === undefined ? [] : [`CPU ${cores.toFixed(1)} cores a worker`])].filter((s) => s !== '').join(', ');
    },
    holds: () => machineHolds(machineNow(), count()),
    // The heaviest reading kept: a spare read mid-boot must not lower what the ceiling divides by.
    weigh: (adapter, bytes) => {
      if (bytes > 0) weights.set(adapter, Math.max(weights.get(adapter) ?? 0, bytes));
    },
    weighCpu: (adapter, cores) => {
      if (Number.isFinite(cores) && cores >= 0) cpu.set(adapter, Math.max(cpu.get(adapter) ?? 0, cores));
    },
    // The heaviest of the last few: one light `tsc` must not let the next check book less than eslint took, and one
    // runaway tree must not be what every check books until the daemon restarts.
    weighCheck: (bytes) => {
      if (!Number.isFinite(bytes) || bytes <= 0) return;
      checks.push(bytes);
      if (checks.length > RECENT_CHECKS) checks.shift();
    },
    checkBytes: () => (checks.length === 0 ? null : Math.max(...checks)),
  };
};
