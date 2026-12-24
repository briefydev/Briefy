// **How many workers may start under pressure** — the arithmetic, and nothing else. Three pressures slow a start, and
// none ever stops one that is running or holds an owner's answer, which never takes a slot (`core/semaphore.ts`):
//
//   - **the plan's pace.** A window three-quarters spent with an hour of five gone will shut long before it reopens,
//     and every worker started into it is a task that queues behind a 429 later. So the cap shrinks by how far the
//     window's spend is ahead of its clock: the headroom left over the time left. Spend that keeps pace slows
//     nothing, however high the number reads.
//   - **the machine's load** cuts no count. Its one-minute average is raised by Briefy's own workers and their checks:
//     on 2026-12-16 eight starts under a limit of six met `load 1.2 a core`, which cut six to five, and three waited 66
//     to 108 s. GNU make and Ninja hold no start on load unless told to (`-l`, no limit by default). Past
//     `PRESSURE.calmPerCore` a core, only the cores a measured adapter books in the semaphore shrink (`cpuBudget`).
//   - **the machine's free memory** (S196). Four workers and their checks — eslint alone 650 MB — took a 16 GB Mac to
//     critical memory twice in an hour while the load read calm, and the ceiling `machineHolds` sets is fixed at boot.
//     So under `PRESSURE.calmFree` of memory free, as the OS itself counts it, **the machine's byte budget** shrinks by
//     the share it is under (`memoryBudget`): memory is held in bytes, a worker and its checks at what they weigh, never
//     as a count of workers (`core/semaphore.ts`). It still names itself in `why`, so a held row says so.
//   - **the login's sessions.** On 2026-10-28 one ChatGPT login ran every Codex worker, up to nine at once, and its
//     streams dropped several at the same second (19:40:17, four tasks). Sessions the vendor closed together are its
//     limit on that login, handled as a plan's window is: the cap a start on that login meets halves for each burst.
//     And however calm, one login never runs more than `PRESSURE.logins` sessions at once (`loginCap`): the semaphore
//     counts the starts placed on it, and the next one waits with its row saying so.
//
// The tightest of the plan and the login holds the count, never below one worker: a
// daemon that is slow is still going (the reason `machineHolds` is never zero). Pure, so the same readings at the same moment are the same
// answer (R7: the sources are `harness/pressure.ts`'s).
import { PRESSURE, QUOTA } from './budgets.js';
import type { Unknown } from './schema.js';

const DROPS = PRESSURE.drops;
const LOGINS: Readonly<Record<string, number>> = PRESSURE.logins;

/** One window of one plan, as `worker.quota` says it (`providers/plan-limits.ts`). */
export type QuotaReading = {
  /** The adapter whose plan this window is (`worker.quota`'s `adapter`): a start weighs it only when it runs there. */
  readonly adapter: string;
  /** The vendor's word, or one a newer build sent that this one has no name for: it presses nothing and is shown as sent. */
  readonly status: 'allowed' | 'allowed_warning' | 'rejected' | Unknown;
  /** The share spent, 0..1, or null where the vendor named none. */
  readonly utilization: number | null;
  /** When the window reopens, in milliseconds, or null where the vendor named no time. */
  readonly resetsAt: number | null;
  /** The vendor's word for the window — `five_hour`, `seven_day` … — which is how long it is. */
  readonly window: string;
  /** When it was heard, in milliseconds: a reading that names no `resetsAt` presses for `QUOTA.unnamedMs` from here. */
  readonly heardAt: number;
};

/** The one-minute load average and the cores it is spread over (`os.loadavg()[0]`, `os.cpus().length`). */
export type Load = { readonly avg: number; readonly cores: number };

/** `memory`: the share of this machine's memory the OS calls free, 0..1 (`harness/pressure.ts machineMemory`), or null
 *  where none was read — a test's machine, a platform with no reading. */
export type PressureInputs = { readonly quota: readonly QuotaReading[]; readonly memory?: number | null; readonly now: number; readonly drops?: readonly Drop[] };

/** A task whose stream its vendor closed (`task.alert` `dropped`), on the adapter whose login it ran on. */
export type Drop = { readonly adapter: string; readonly taskId: string; readonly heardAt: number };

/** Where a start is placed (`harness/assign.ts Placement`): the adapter it runs on, and `billed` when that adapter bills a
 *  key (S115) — work the day's dollars hold and no plan's window does. `asked`: the user's own request in the chat, whose
 *  turn waits on it, so no plan's pace slows it. Absent, a start's placement is not known. */
export type Start = { readonly adapter: string; readonly billed?: true; readonly asked?: true };

/** The cap a start meets now, and why it is under the owner's number — '' when nothing presses. */
export type Admission = { readonly cap: number; readonly why: string };

const WEEK_MS = 604_800_000;

/** How long each window the vendor names is: its spend is paced against its own clock, never another's. */
const WINDOW_MS: Readonly<Record<string, number>> = {
  five_hour: QUOTA.windowMs,
  seven_day: WEEK_MS,
  seven_day_opus: WEEK_MS,
  seven_day_sonnet: WEEK_MS,
  seven_day_overage_included: WEEK_MS,
};

const PERCENT = 100;

type Share = { readonly share: number; readonly why: string };

const CALM: Share = { share: 1, why: '' };

/** A number this arithmetic can use: finite, and not below zero. */
const usable = (n: number): boolean => Number.isFinite(n) && n >= 0;

/** When a reading stops pressing: the window's reopening, or — where the vendor named none, as a room's refusal and a
 *  plan's usage spent never do — `QUOTA.unnamedMs` after it was heard, so a no that is never taken back still ages out
 *  as the backoff on it does (`harness/quota.ts`). */
export const endsAt = (r: Pick<QuotaReading, 'resetsAt' | 'heardAt'>): number => r.resetsAt ?? r.heardAt + QUOTA.unnamedMs;

/** A reading this cannot use: a time or a share that is no number, or a window that has already reopened, whose spend
 *  is the last window's and presses on nothing. */
const unusable = (r: QuotaReading, now: number): boolean =>
  !usable(now) || !usable(r.heardAt) || !usable(endsAt(r)) || endsAt(r) <= now || (r.utilization !== null && !usable(r.utilization));

/** What one window leaves of the cap, 0..1 — or null for a reading it cannot use. */
export const quotaShare = (r: QuotaReading, now: number): Share | null => {
  if (unusable(r, now)) return null;
  if (r.status === 'rejected') return { share: 0, why: 'plan window shut' };
  const length = WINDOW_MS[r.window];
  // Nothing to pace by: the vendor's own warning is the whole signal, and no warning is no pressure.
  if (r.utilization === null || r.resetsAt === null || length === undefined) return r.status === 'allowed_warning' ? { share: PRESSURE.warningShare, why: 'plan near its limit' } : CALM;
  const left = 1 - Math.min(1, r.utilization);
  const time = Math.min(1, (r.resetsAt - now) / length);
  return left >= time ? CALM : { share: left / time, why: `plan ${String(Math.round(r.utilization * PERCENT))}% used` };
};

/** What the machine's load leaves of the worker cores, 0..1 — or null for a reading it cannot use (no cores, no number). */
export const loadShare = (l: Load): Share | null => {
  if (!usable(l.avg) || !Number.isInteger(l.cores) || l.cores < 1) return null;
  const perCore = l.avg / l.cores;
  return perCore <= PRESSURE.calmPerCore ? CALM : { share: PRESSURE.calmPerCore / perCore, why: `load ${perCore.toFixed(1)} a core` };
};

/** Measured workers share this many cores under load, at what each adapter actually spends. */
export const cpuBudget = (ceiling: number, load: Load): number => ceiling * (loadShare(load)?.share ?? 1);

/** What the machine's free memory leaves of the cap, 0..1 — or null for a reading it cannot use (none, no share). */
export const memoryShare = (free: number | null | undefined): Share | null => {
  if (free === null || free === undefined || !usable(free) || free > 1) return null;
  return free >= PRESSURE.calmFree ? CALM : { share: free / PRESSURE.calmFree, why: `memory ${String(Math.round(free * PERCENT))}% free` };
};

/** What the machine's free memory leaves of its byte budget `ceiling` (`core/limits.ts machineBytes`): all of it when
 *  memory is calm, the share it is under `PRESSURE.calmFree` when not — or null where no reading was taken or the ceiling
 *  is no number, and memory then holds nothing back, as it never did on a machine stated rather than read. */
export const memoryBudget = (ceiling: number, free: number | null | undefined): number | null => {
  const m = memoryShare(free);
  return m === null || !usable(ceiling) ? null : Math.floor(ceiling * m.share);
};

/** The sessions each burst of `drops` closed, oldest first: drops still inside `DROPS.holdMs`, in runs `DROPS.sameMs`
 *  apart, of `DROPS.burst` tasks or more — one task's own retries count once, and one drop alone is no limit. */
const bursts = (drops: readonly Drop[], now: number): readonly number[] => {
  const live = drops.filter((d) => usable(d.heardAt) && d.heardAt <= now && now - d.heardAt < DROPS.holdMs).sort((a, b) => a.heardAt - b.heardAt);
  const runs: Drop[][] = [];
  for (const d of live) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    if (run !== undefined && last !== undefined && d.heardAt - last.heardAt <= DROPS.sameMs) run.push(d);
    else runs.push([d]);
  }
  return runs.map((run) => new Set(run.map((d) => d.taskId)).size).filter((n) => n >= DROPS.burst);
};

/** What the sessions one login's vendor closed together leave of the cap, 0..1: `DROPS.share` for each burst. */
const dropShare = (adapter: string, drops: readonly Drop[], now: number): Share => {
  const seen = bursts(drops.filter((d) => d.adapter === adapter), now);
  const newest = seen.at(-1);
  return newest === undefined ? CALM : { share: DROPS.share ** seen.length, why: `${adapter} closed ${String(newest)} sessions at once` };
};

/** The sessions one login holds at once for a start placed as `start` (`PRESSURE.logins`), and the words its held row
 *  says — null for an adapter on no shared login, a start billed to a key, or one whose placement is not known. */
export const loginCap = (start?: Start): Admission | null => {
  const cap = start === undefined || start.billed === true ? undefined : LOGINS[start.adapter];
  return start === undefined || cap === undefined ? null : { cap, why: `${start.adapter} login holds ${String(cap)} sessions at once` };
};

/** A `loginCap` reason, read back by the row that names only the hold it is under (`core/limits.ts queuedLine`). */
export const isLoginWhy = (why: string): boolean => / login holds \d+ sessions at once$/u.test(why);

/** The tightest of the shares, with the reason each pressing one gives — the plan's first, then memory's. */
const tightest = (shares: readonly (Share | null)[]): Share => {
  const pressing = shares.filter((s): s is Share => s !== null && s.share < 1);
  if (pressing.length === 0) return CALM;
  const why = [...new Set(pressing.map((s) => s.why))].join(', ');
  return { share: Math.min(...pressing.map((s) => s.share)), why };
};

/** The readings a start answers to: **a plan's window slows only a start placed on that plan** (S213). One on a billed
 *  adapter meets none — the day's dollars and the machine hold it — and one whose placement is not known meets them all,
 *  as does one that names no adapter: a placement this cannot use never slips past every plan. */
const weighed = <T extends { readonly adapter: string }>(readings: readonly T[], start: Start | undefined): readonly T[] =>
  start === undefined || start.adapter === '' ? readings : start.billed === true ? [] : readings.filter((r) => r.adapter === start.adapter);

/** `cap` — the owner's number, the machine's ceiling already applied — under the plan's pace and the login's drops, for
 *  the start placed as `start` says; `why` names memory too, whose bytes `memoryBudget` holds. A cap that is no whole
 *  positive number is refused as given: this only ever lowers a limit, and never invents one. */
export const admission = (cap: number, i: PressureInputs, start?: Start): Admission => {
  if (!Number.isInteger(cap) || cap < 1) return { cap, why: '' };
  const drops = i.drops ?? [];
  const logins = [...new Set(weighed(drops, start).map((d) => d.adapter))].map((adapter) => dropShare(adapter, drops, i.now));
  const paced = start?.asked === true ? [] : weighed(i.quota, start);
  const plan = tightest([...paced.map((r) => quotaShare(r, i.now)), ...logins]);
  const all = tightest([plan, memoryShare(i.memory)]);
  if (all.share >= 1) return { cap, why: '' };
  return { cap: Math.max(1, Math.min(cap, Math.floor(cap * plan.share))), why: all.why };
};
