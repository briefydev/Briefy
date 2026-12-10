// Where the six limits actually come from on a running daemon (P14). `core/limits.ts` owns the shape and the
// arithmetic; this owns the **sources**, and there are four of them:
//
//   1. the defaults in `core/budgets.ts`;
//   2. `limits` in `~/.briefy/config.json` — the daemon's own, live, so a number changed there is in force from
//      the next spawn without a restart;
//   3. the owner's own standing rules — "run at most 3 workers here" — read from memory, live for the same
//      reason;
//   4. `limits` in a repo's committed `.briefy.json`, which wins where it speaks.
//
// **A rule sits under the declaration**, which is not the obvious order. A rule is global memory (A7: rules,
// feedback and who you are are not one repo's), so one typed while attached to repo B is stored with no repo at
// all and would otherwise override a number repo A had committed *about itself*. So: a rule is the owner's
// standing word wherever a repo has not said otherwise, and a declaration is about one repo and wins there.
//
// **Money has one grammar and it is P12's.** `spend up to $100 a goal` and `… a day` are `memory/rules.ts`
// `liftOf`. The **goal's** dollars are P12's outright — the floors enforce `floors.ts goalCeiling`, so this only
// *reports* that number and neither a config field nor a declaration may set a second one nothing holds anyone
// to (R7). The **day** is P14's, because nothing enforced it at all: a file may set it, and the owner's newest
// `spend up to $N a day` sets it over any file, up or down (task row 75).
// What `core/limits.ts` reads out of a rule is the worker counts, which that grammar does not cover.
//
// Two of the fields are the **daemon's** and a repo may not raise them: `workers` is the limit across every
// repo it serves (§13), and `queued` the most starts its one queue holds. A repo that writes `workers` is read as
// speaking about itself — it becomes its own `here` — rather than raising a ceiling that is not its to raise. Money
// is settable from anywhere, because the spend a ceiling is compared against is the whole daemon's day either way
// (`spend.ts`).
import { cpus, totalmem } from 'node:os';
import { DEFAULT_LIMITS, fleetWorkersOf, holdsNote, limitsOfRules, machineBytes, machineCores, machineHolds, resolveLimits, startBytes, type Count, type FleetRule, type LimitName, type LimitPatch, type Limits, type Machine } from '../core/limits.js';
import type { Admission, Start } from '../core/pressure.js';
import type { SlotCaps } from '../core/semaphore.js';
import { ownSource } from '../memory/curator.js';
import type { Store } from '../memory/store.js';
import { goalCeiling, liftsIn, spendSaid } from './floors.js';
import type { Lift } from '../memory/rules.js';

/** What a repo contributes, recorded when it attaches: its declaration read once from the checkout, and its
 *  rules read live — a rule written this minute holds from the next spawn. `lifts` is the money half of the
 *  same rules, already parsed by P12's grammar. */
type RepoLimits = { readonly declared: LimitPatch; readonly rules: () => readonly string[]; readonly lifts: () => readonly Lift[] };

/** Every limit as it stands, with the one thing a number alone cannot say: what was asked for, and what this
 *  machine will actually hold (the addendum). */
type LimitView = { readonly limits: Limits; readonly asked: number; readonly holds: number; readonly note: string; /** What the owner's own rules set — read back on `/status` (P14). */ readonly rules: LimitPatch };

/** What `/status` is asked for, and what the bar's right side needs (P14): the live queue, the limits behind it, the
 *  one line a shut vendor window is worth, and why fewer run than the limit (`slowed`: `plan 96% used`, or ''). */
export type FleetStatus = {
  readonly wip: { readonly taken: number; readonly waiting: number; readonly limit: number };
  readonly view: LimitView;
  /** `quota: waiting 4 min`, or '' — the ordinary case. */
  readonly quota: string;
  readonly slowed?: string;
};

export type Fleet = {
  /** This repo's limits — '' for the daemon's own, which is what a bare folder and the semaphore's global cap read. */
  readonly of: (repo: string) => Limits;
  readonly view: (repo: string) => LimitView;
  /** A repo attached: its declaration and its rules join the fold from now on. */
  readonly attach: (repo: string, src: RepoLimits) => void;
  /** What the WIP semaphore asks at every decision (`core/semaphore.ts`): the daemon's cap under the plan's pace and
   *  the machine's load, when either presses (`core/pressure.ts`) — a plan's pace only for a start placed on that plan. */
  readonly caps: SlotCaps;
  /** Why a start placed as `start` is slowed right now — `plan 82% used, load 1.6 a core` — or '' when nothing presses it. */
  readonly slowed: (start?: Start) => string;
  /** How many workers this machine holds at once, with no repo's rules read: what a queued row names (P14). */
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

const NO_RULES = (): readonly FleetRule[] => [];

/** How many of the latest checks weighed a check lane's booking reads the heaviest of. */
const RECENT_CHECKS = 10;

/** `pressure` slows starts by the plan's pace and the machine's load (`harness/pressure.ts`); it only ever lowers the
 *  daemon's cap, so `of`, `view` and `/status` still read the owner's own numbers. `rules`: every repo's rules, read live,
 *  for the count a rule sets across all of them (S198) — the daemon's cap read no rule at all before, so "workers 2"
 *  held no slot and the default six ran after a restart. `budget`: the bytes free memory leaves of the machine's share
 *  (`harness/pressure.ts`); without it, memory holds nothing back. `login`: the sessions one login holds at once
 *  (`core/pressure.ts loginCap`); without it, a login holds as many as the daemon's cap. */
export const createFleet = (o: { readonly global: () => LimitPatch; readonly machine?: Machine; readonly pressure?: (cap: number, start?: Start) => Admission; readonly login?: (start?: Start) => Admission | null; readonly budget?: (ceiling: number) => number | null; readonly cpuBudget?: (ceiling: number) => number; readonly rules?: () => readonly FleetRule[]; /** How the count is made (`core/limits.ts Count`), read live: `scale.countFollowsMemory`. */ readonly count?: () => Count }): Fleet => {
  const pressed = o.pressure ?? UNPRESSED;
  const fleetRules = o.rules ?? NO_RULES;
  const repos = new Map<string, RepoLimits>();
  const host = o.machine ?? thisMachine();
  const weights = new Map<string, number>();
  const cpu = new Map<string, number>();
  const cpuOf = (start?: Start): number | undefined => start === undefined ? undefined : cpu.get(start.adapter);
  const measured = (start?: Start): Start | undefined => {
    const cores = cpuOf(start);
    return start === undefined || cores === undefined ? start : { ...start, cores };
  };
  // The heaviest adapter weighed, because a ceiling that is optimistic about memory is not a ceiling (P14).
  const heaviest = (): number | undefined => (weights.size === 0 ? undefined : Math.max(...weights.values()));
  const checks: number[] = [];
  const checkPeak = (): number | undefined => (checks.length === 0 ? undefined : Math.max(...checks));
  const machineNow = (): Machine => {
    const workerBytes = heaviest();
    return { ...host, ...(workerBytes === undefined ? {} : { workerBytes }) };
  };
  const count = (): { readonly count: Count } => ({ count: o.count?.() ?? 'fixed' });
  /** Only this adapter's worker, else the heaviest weighed, else the measured constant.
   *  A waiting worker holds no check bytes; the check lane books those when it runs. */
  const costOf = (start?: Start): number => startBytes((start === undefined ? undefined : weights.get(start.adapter)) ?? heaviest());
  const liftsOf = (repo: string): readonly Lift[] => repos.get(repo)?.lifts() ?? [];

  /** What the owner's rules ask for here: the daemon's own count, then this repo's — the worker counts `core/limits.ts`
   *  reads out of a rule. Money is not here: the owner's spend rules are said over the folded answer, below. */
  const rulesIn = (repo: string): LimitPatch => {
    const src = repos.get(repo);
    return { ...fleetWorkersOf(fleetRules(), o.global().workers ?? DEFAULT_LIMITS.workers), ...(src === undefined ? {} : repoScoped(limitsOfRules(src.rules()))) };
  };

  const of = (repo: string): Limits => {
    const lifts = liftsOf(repo);
    const folded = resolveLimits({ global: o.global(), repo: repoScoped(repos.get(repo)?.declared ?? {}), rules: rulesIn(repo), machine: machineNow(), ...count() });
    // The day is the files' until the owner says a number: their newest `spend up to $N a day` is the day, over any
    // file, up or down (task row 75). **The goal's dollars are not ours at all** — the floors enforce `goalCeiling`,
    // and a second number here would be a ceiling `/status` reports and nothing holds anyone to (R7).
    return { ...folded, dayUsd: spendSaid(lifts, 'day') ?? folded.dayUsd, goalUsd: goalCeiling(lifts) };
  };
  return {
    of,
    view: (repo) => {
      const limits = of(repo);
      const asked = o.global().workers ?? limits.workers;
      const holds = machineHolds(machineNow(), count());
      return { limits, asked, holds, note: holdsNote(asked, holds), rules: rulesIn(repo) };
    },
    attach: (repo, src) => {
      repos.set(repo, src);
    },
    caps: {
      all: (start) => pressed(of('').workers, measured(start)).cap,
      here: (group) => of(group).here,
      login: (start) => o.login?.(start)?.cap ?? Number.POSITIVE_INFINITY,
      queued: () => of('').queued,
      memory: { budget: () => o.budget?.(machineBytes(host)) ?? null, ceiling: () => machineBytes(host), cost: costOf },
      cpu: { budget: () => o.cpuBudget?.(machineCores(host)) ?? null, cost: cpuOf },
    },
    slowed: (start) => {
      const why = pressed(of('').workers, measured(start)).why;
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
    checkBytes: () => checkPeak() ?? null,
  };
};

/** The rule texts this repo is held to, as the fleet reads them: the owner's global rules and this repo's own.
 *  The same read `harness/never.ts` makes — one store, one kind, no second table (R7). */
export const ruleTextsFor = (store: Store, repo: string): readonly string[] => {
  const rules = store.byKind('rule', repo);
  return rules.ok ? rules.value.map((m) => m.text) : [];
};

/** Every rule the daemon keeps, every repo's, as its own cap reads them (S198): with where each holds and who said it,
 *  since only the owner's own words set the daemon's count, and one repo's may only lower it (`fleetWorkersOf`). */
export const fleetRulesOf = (store: Store) => (): readonly FleetRule[] => {
  const rules = store.byKind('rule');
  return rules.ok ? rules.value.map((m) => ({ text: m.text, everywhere: m.repo === null, own: ownSource(m.source) })) : [];
};

/** Everything a repo contributes, from the one store: what it declared, its rules, and the lifts in them. */
export const repoLimitsOf = (store: Store, repo: string, declared: LimitPatch): RepoLimits => ({
  declared,
  rules: () => ruleTextsFor(store, repo),
  lifts: () => liftsIn(store, repo),
});
