// The limits, as the owner's numbers rather than as constants (P14). They existed — six tasks at once for
// the whole daemon, one warm spare, three sub-agents, five dollars a goal, twenty-five a day — and
// not one of them could be seen or set: no command, no config field and no rule reached any of them, and the
// daily one was enforced nowhere at all.
//
// This file is the **shape and the arithmetic**, and nothing else: what a limit is, what it defaults to, how a
// written one is read, how the four sources fold into one answer, and the ceiling the machine itself imposes
// whatever the owner asks for. Where the sources actually are — the config file, the repo's declaration, the
// rules in memory, this machine's own RAM and cores — is `harness/limits.ts`, because those are a daemon's and
// this layer depends on nothing.
//
// One owner per number (R7): `budgets.ts` still holds every default, and this is the only place that decides
// which of the four sources wins.
import { availableParallelism } from 'node:os';
import { z } from 'zod';
import { BUDGET, KILL, WORKER } from './budgets.js';
import { isLoginWhy } from './pressure.js';
import { plural } from './words.js';
import type { Lane, Rank } from './semaphore.js';

/** Everything the owner may set. `here` is the one number that was never a constant at all: the WIP limit is
 *  the daemon's, across every repo it serves (§13), so a task in repo B waited behind six in repo A with no
 *  way to say "at most three of those may be mine" (§25.26 row 11). */
export type Limits = {
  /** Tasks this daemon runs at once, across every repo. */
  readonly workers: number;
  /** Tasks one repo runs at once — never more than `workers`. */
  readonly here: number;
  /** Warm spares per adapter: the boot the first task does not pay for. */
  readonly spares: number;
  /** Sub-agents one worker may start. */
  readonly fanOut: number;
  /** A goal's own spend, where a vendor reports one. **Reported, not set here** (P12): the floors enforce it
   *  and `/budget <usd>` sets it, so `limitsSchema` does not accept it — a number in a file that nothing holds a
   *  goal to is worse than no number. */
  readonly goalUsd: number;
  /** Everything this daemon runs in a day. */
  readonly dayUsd: number;
  /** The cores one task's processes may hold for ten minutes before its row says so (`harness/cpu-budget.ts`). */
  readonly workerCores: number;
  /** Starts that may wait for a slot at once, across every repo (`core/semaphore.ts`): past it a new build start is
   *  refused, said why. The daemon's alone, as `workers` is: a repo has no queue of its own (`harness/limits.ts`). */
  readonly queued: number;
};

export type LimitName = keyof Limits;

export type LimitPatch = Partial<Limits>;

/** The fields a **file** may write. `goalUsd` is not one of them: the floors read it from the `goalUsd` setting
 *  (`/budget`), so a number here would be a ceiling nothing holds a goal to. A file that still names a removed cap (`legs`,
 *  2026-12-13; `taskRequestTokens` and `goalRequestTokens`, 2026-12-15) reads as any other: the schema below leaves the
 *  word out, with no note, and the next write of `config.json` drops it. */
export const WRITABLE: readonly Exclude<LimitName, 'goalUsd'>[] = ['workers', 'here', 'spares', 'fanOut', 'dayUsd', 'workerCores', 'queued'];

/** The share of the machine's cores one task's processes may hold for long (`workerCores`). */
const CORE_SHARE = 0.5;

export const DEFAULT_LIMITS: Limits = {
  workers: KILL.wipLimit,
  here: KILL.wipLimit,
  spares: WORKER.poolSize,
  fanOut: KILL.fanOut,
  goalUsd: BUDGET.perGoalUsd,
  dayUsd: BUDGET.perDayUsd,
  // Half the machine: #2300's model server held most of it for hours (2026-10-28), and every check went red on time.
  workerCores: Math.max(1, Math.floor(availableParallelism() * CORE_SHARE)),
  queued: KILL.queued,
};

/** What a `limits` object may hold, in `config.json` and in a repo's `.briefy.json`. Every field is optional
 *  and absence means the default — the same contract the rest of the config has. A count of zero workers is a
 *  daemon that runs nothing, which is a mistake and never an instruction; a *spare* count of zero is a real
 *  choice (boot on demand), so that one alone may be zero. */
export const limitsSchema = z
  .object({
    workers: z.number().int().positive(),
    here: z.number().int().positive(),
    spares: z.number().int().min(0),
    fanOut: z.number().int().nonnegative(),
    dayUsd: z.number().positive(),
    workerCores: z.number().positive(),
    queued: z.number().int().positive(),
  })
  .partial();

/** A `limits` object as a file wrote it, narrowed to the fields it actually names. A key the file left out is
 *  **dropped** rather than carried as `undefined`: a patch is what was written, and a key present-but-empty
 *  would overwrite the source underneath it with nothing. One bad field costs only that field, the way the rest
 *  of the config already reads (`core/config.ts` `salvage`). */
export const asLimitPatch = (value: unknown): LimitPatch => {
  const parsed = limitsSchema.safeParse(value);
  if (!parsed.success) return {};
  const out: Partial<Record<LimitName, number>> = {};
  for (const name of WRITABLE) {
    const n = parsed.data[name];
    if (n !== undefined) out[name] = n;
  }
  return out;
};

const KB = 1024;
const MB = KB * KB;
/** The measured median, in megabytes. */
const WORKER_MB = 151;

/** What one worker costs this machine, **measured and not guessed** (R23). P16 weighed a booted, idle vendor
 *  client at a median of 146 MB on its terminal path and 151 MB on its stream path, 15 samples each over 45 s
 *  (`notes/sessions/2026-09-08-p16-light-workers.md`, 2026-09-08, macOS arm64). The larger of the two is the
 *  number here, because a ceiling that is optimistic about memory is not a ceiling. Briefy's own light worker
 *  is no process at all — 8 of them moved the host by 0.1 MB — so it costs none of this, and the ceiling is
 *  conservative by exactly that much. */
const WORKER_BYTES = WORKER_MB * MB;
// …until this machine has weighed one of its own: a booted spare's resident memory, read off the process table
// (P15, `workers/weigh.ts`), replaces the constant from then on.

/** The share of the machine's RAM the workers may have. **Not `os.freemem()`**: on macOS that reads 0.18 GB of
 *  a 16 GB machine because the OS holds the rest as cache, so a ceiling computed from it would be 1 on a
 *  machine that runs ten without noticing (measured here, 2026-09-11). Half leaves the other half to the OS,
 *  the daemon, the editor and the developer's own build. */
const RAM_SHARE = 0.5;

/** One core stays the daemon's: it paints every client, sweeps the hooks and runs the verifier's checks. */
const CORES_KEPT = 1;

export type Machine = { readonly totalBytes: number; readonly cores: number; /** What one worker weighs here, once a spare has been weighed (P15). */ readonly workerBytes?: number };

/** How the count is made (scale step 5, `scale.countFollowsMemory`): `fixed` — what memory and cores−1 hold, the smaller;
 *  `memory` — the byte budget alone: the RAM share over one worker's weight. Running checks book separately. */
export type Count = 'fixed' | 'memory';

/** The bytes every worker and every check on this machine share, whichever repo runs them: the same half of its
 *  RAM `machineHolds` divides, held as one budget in the daemon's one semaphore (`core/semaphore.ts`). */
export const machineBytes = (m: Machine): number => Math.floor(m.totalBytes * RAM_SHARE);

/** The worker cores, leaving the daemon its own, and never preventing one worker from making progress. */
export const machineCores = (m: Machine): number => Math.max(1, m.cores - CORES_KEPT);

/** The cores a start books until its kind's use is measured: one, as `machineHolds` counts a worker. */
export const START_CORES = 1;

/** The cores a count of starts is held to, at `START_CORES` each: null where memory alone makes the count. */
export const coresCounted = (m: Machine, count: Count): number | null => (count === 'memory' ? null : machineCores(m));

/** `share`, the cores builds may hold between them, for a build; for a review, the core that share leaves free too. */
export const coresIn = (lane: Lane, m: Machine, share: number | null): number | null =>
  share === null || lane === 'work' ? share : share + Math.max(0, m.cores - machineCores(m));

/** How many workers this machine can really hold at once: memory and cores, the smaller of the two. Never zero
 *  — a machine that can hold no worker at all cannot run Briefy, and answering 0 would turn a tight laptop into
 *  a daemon that queues for ever rather than one that is slow. */
export const machineHolds = (m: Machine, o: { readonly count?: Count } = {}): number =>
  Math.max(1, Math.min(Math.floor(machineBytes(m) / startBytes(m.workerBytes)), coresCounted(m, o.count ?? 'fixed') ?? Number.POSITIVE_INFINITY));

/** What one worker's checks hold at their peak, **measured** (S196): eslint alone held 650 MB on the owner's 16 GB Mac
 *  while four workers ran, and took it to critical memory twice in an hour… */
const CHECK_MB = 650;
export const CHECK_BYTES = CHECK_MB * MB;
// …until this machine has weighed one of its own checks: the heaviest process tree a check ran here
// (`harness/check-lane.ts`) replaces the constant from then on, as a weighed spare replaces WORKER_BYTES.

/** What one start reserves of `machineBytes`: its worker weighed here (P15), else the measured constant.
 *  Checks book their own weighed bytes in the existing check lane, only while running. */
export const startBytes = (workerBytes?: number): number => workerBytes ?? WORKER_BYTES;

/** What one heavy check may take beside other work of Briefy's (`workers/env.ts checkEnv`): a heap in megabytes, and the threads its pools may run.
 *  The heap is each node process's own ceiling, so a runaway dies rather than takes the machine; a check lane books
 *  its weighed tree, never this ceiling.
 *  The machine-wide check queue (`harness/check-lane.ts`) runs as many at once as the cores the daemon leaves hold. */
export const CHECKS = { heapMb: 2048, threads: 2 } as const;

/** How many heavy checks this machine runs at once: the cores the daemon leaves, at `CHECKS.threads` each, never none. */
export const checkLanes = (cores: number): number => Math.max(1, Math.floor((cores - CORES_KEPT) / CHECKS.threads));

/** The owner asked for more than the machine holds: keep ours, and say both numbers (the addendum, 17:03).
 *  '' when what was asked for fits, because there is nothing to report then. */
export const holdsNote = (asked: number, holds: number): string =>
  asked <= holds ? '' : `you asked for ${String(asked)}; this machine holds about ${String(holds)} at once — the rest queue`;

export type LimitSources = {
  /** `config.json`: the daemon's own, for every repo on it. */
  readonly global: LimitPatch;
  /** This repo's `.briefy.json`: what the team ships with the checkout. */
  readonly repo: LimitPatch;
  /** The owner's settings: above the config file, and below a repo's own declaration, which is about that repo alone. */
  readonly settings: LimitPatch;
  readonly machine: Machine;
  /** How the count is made where nothing asked for one (`Count`). */
  readonly count?: Count;
};

/** The four sources folded into one answer — the defaults, then the daemon's config, then the owner's settings,
 *  then this repo's own declaration — with the machine's ceiling applied last, because it is the only one
 *  of the five that is not an opinion. `here` follows `workers` unless something asked for it by name,
 *  otherwise raising the daemon's limit to 20 would leave every repo silently capped at the old six. */
export const resolveLimits = (s: LimitSources): Limits => {
  const holds = machineHolds(s.machine, { count: s.count ?? 'fixed' });
  // The default is what the machine holds: a number asked for — the config, a setting, the repo — still wins.
  const own: Limits = { ...DEFAULT_LIMITS, workers: holds, here: holds, ...s.global, ...s.settings };
  // A repo's committed file may lower the person's daily money ceiling, never raise it.
  const asked: Limits = { ...own, ...s.repo, dayUsd: Math.min(own.dayUsd, s.repo.dayUsd ?? own.dayUsd) };
  const workers = Math.min(asked.workers, holds);
  const named = s.repo.here ?? s.settings.here ?? s.global.here ?? null;
  return { ...asked, workers, here: Math.min(named ?? workers, workers) };
};

const USD_DECIMALS = 2;
const usd = (n: number): string => `$${Number.isInteger(n) ? String(n) : n.toFixed(USD_DECIMALS)}`;

/** What a setting that sets a limit is worth saying back — `at most 3 workers at once`. */
export const limitSaid = (p: LimitPatch): string =>
  [
    p.workers === undefined ? '' : `at most ${plural(p.workers, 'worker')} at once`,
    // Beside the daemon's own count, the repo's says where it holds, or the two read as one said twice (S198).
    p.here === undefined ? '' : `at most ${plural(p.here, 'worker')} ${p.workers === undefined ? 'at once' : 'here'}`,
    p.spares === undefined ? '' : `${plural(p.spares, 'warm spare')} per adapter`,
    p.fanOut === undefined ? '' : p.fanOut === 0 ? 'no sub-agents' : `at most ${plural(p.fanOut, 'sub-agent')} per worker`,
    p.goalUsd === undefined ? '' : `at most ${usd(p.goalUsd)} a goal`,
    p.dayUsd === undefined ? '' : `at most ${usd(p.dayUsd)} a day`,
  ]
    .filter((said) => said !== '')
    .join(' · ');

/** What the fleet is doing, in the six words the bar's right side wants: `6/8 running · 3 queued`. One owner
 *  (R7) — `/status` says it in words and the bar draws it, and the two may never count differently. */
export const fleetLine = (w: { readonly taken: number; readonly waiting: number; readonly limit: number }): string =>
  `${String(w.taken)}/${String(w.limit)} running · ${String(w.waiting)} queued`;

/** How every queued row opens: a surface that already says `queued` reads the reason after it (`ui/status.ts`). */
export const QUEUED = 'queued · ';

/** Where a task stands for a slot: `next`, then `2nd`, `3rd`, `4th` … `11th`, `12th`, `13th`, `21st`. */
const TEENS_FROM = 11;
const TEENS_TO = 13;
const TENS_OF = 10;
const HUNDREDS_OF = 100;
const SUFFIX: Readonly<Record<number, string>> = { 1: 'st', 2: 'nd', 3: 'rd' };
const placeSaid = (place: number): string => {
  if (place <= 1) return 'next';
  const teen = place % HUNDREDS_OF >= TEENS_FROM && place % HUNDREDS_OF <= TEENS_TO;
  return `${String(place)}${teen ? 'th' : (SUFFIX[place % TENS_OF] ?? 'th')}`;
};

/** Each rank as a queued row names it, in the order a freed slot goes (S58). */
const RANK_SAID: Readonly<Record<Rank, string>> = { first: 'put first by you', review: 'review', build: 'build' };

const FOR_A_SLOT = ' for a slot · ';
const SLOWED = 'slowed: ';

/** Why this task is not running, on its own row, **naming what holds it**. A limit that holds work back and says
 *  nothing is the row the owner reads as stuck (§25.26 row 11), and one that names the wrong limit sends them to
 *  raise a number that is not in the way: a two-core box holds one worker, and its second task read `1 of 1
 *  running here` — a repo cap nobody set — so Briefy looked idle for a reason nothing on screen gave (P14).
 *
 *  Three holders, three sentences, because each has a different answer: the repo's own cap is raised in this repo;
 *  the machine's ceiling is not raised at all; the daemon's limit is raised for every repo at once. The repo's cap
 *  holds only where it is **tighter** than the daemon's — `here` follows `workers` unless something named it. A
 *  fourth, pressure, is raised by no number at all: it eases as the plan's pace or the machine's load does. */
/** A held resource names its own measurement, never another resource's pressure. */
const budgetWait = (kind: 'cpu' | 'memory', slowed = ''): string => {
  const word = kind === 'cpu' ? 'CPU' : 'memory';
  const why = slowed.split(', ').find((s) => s.startsWith(`${word} `));
  if (why !== undefined) return `${SLOWED}${why}`;
  return kind === 'cpu' ? 'slowed: CPU budget in use' : 'memory budget in use';
};

/** A slowing reason the row held by `blocked` names: a login's ceiling only on the row the login holds, never on one the
 *  count holds; memory and CPU only where no hold was read (they name themselves through `budgetWait`). */
const holdsThis = (why: string, blocked: 'memory' | 'cpu' | 'count' | 'here' | 'login' | '' | undefined): boolean => {
  if (blocked === 'login' || isLoginWhy(why)) return blocked === 'login' && isLoginWhy(why);
  return blocked === undefined || (!why.startsWith('memory ') && !why.startsWith('CPU '));
};

/** How a queued row opens: `queued · `, then the rank it waits in where one is known. */
const headOf = (rank: Rank | null | undefined): string => `${QUEUED}${rank === undefined || rank === null ? '' : `${RANK_SAID[rank]} · `}`;

export const queuedLine = (o: {
  /** The repo's own count of workers, which never holds a review. */
  readonly here: { readonly running: number; readonly limit: number };
  /** The places of the lane it waits in (`core/semaphore.ts Lane`): a worker's unless `lane` says review. */
  readonly all: { readonly taken: number; readonly limit: number };
  readonly lane?: Lane | null;
  readonly place: number;
  /** How many workers this machine holds at once (`machineHolds`): the daemon's limit when that is the one in the way. */
  readonly holds: number;
  /** Why starts are slowed (`core/pressure.ts`), or '': a fourth holder, raised by nothing the owner sets — it eases
   *  as the plan's pace or the machine's load does. */
  readonly slowed?: string;
  /** The rank it waits in (S58, `core/semaphore.ts RANKS`): said first, so a row behind a review reads why it is. */
  readonly rank?: Rank | null;
  /** The semaphore's actual admission hold for this waiter, rather than a guess from the displayed count. */
  readonly blocked?: 'memory' | 'cpu' | 'count' | 'here' | 'login' | '';
}): string => {
  const head = headOf(o.rank);
  if (o.blocked === 'cpu' || o.blocked === 'memory') return `${head}${placeSaid(o.place)}${FOR_A_SLOT}${budgetWait(o.blocked, o.slowed)}`;
  if (o.lane !== 'review' && o.here.running >= o.here.limit && o.here.limit < o.all.limit) return `${head}${String(o.here.running)} of ${String(o.here.limit)} running here`;
  const slowed = (o.slowed ?? '').split(', ').filter((why) => holdsThis(why, o.blocked)).join(', ');
  const what = o.lane === 'review' ? ' reviews' : '';
  const holder = slowed !== '' ? `${SLOWED}${slowed}` : o.all.limit >= o.holds ? `this machine holds ${String(o.holds)}${what}` : `${String(o.all.taken)} of ${String(o.all.limit)}${what} running`;
  return `${head}${placeSaid(o.place)}${FOR_A_SLOT}${holder}`;
};

/** Whether a `queuedLine` is a review's, or a review's fix, read back by the file that writes it (`harness/reopen.ts`). */
export const queuedReview = (line: string): boolean => line.startsWith(`${QUEUED}${RANK_SAID.review} · `);

/** **What `/first` did, said as exactly that** (2026-11-03): it moves a waiter ahead of the queue and frees no slot, so
 *  nothing starts now and nothing running is stopped (`core/semaphore.ts first`). `ahead` is the waiters still before
 *  it — only those put first earlier; `held` is a hold it keeps (no slot goes to it until that lifts); `login` is the
 *  login whose sessions are all running (`blockedBy` 'login', `core/pressure.ts loginCap`): only one of those ending
 *  frees a slot it can use. */
export const firstLine = (o: {
  readonly taskId: string;
  readonly ahead: number;
  readonly held: string;
  readonly login?: { readonly adapter: string; readonly cap?: number };
}): string => {
  const behind = o.ahead > 0 ? ` but the ${plural(o.ahead, 'task')} you put first before it,` : '';
  const head = `task #${o.taskId} goes ahead of every waiter${behind} and starts when the next slot frees; nothing running is stopped for it`;
  if (o.held !== '') return `${head} · held: ${o.held}, so no slot goes to it until that lifts`;
  if (o.login === undefined) return head;
  const all = o.login.cap === undefined ? `all ${o.login.adapter} sessions` : `all ${String(o.login.cap)} ${o.login.adapter} sessions`;
  return `${head} · ${all} are running, so it starts only when one of them ends`;
};

/** A queued task held where it stands (S197, `core/semaphore.ts hold`): no slot goes to it, whatever is free, and its
 *  row names what holds it — `queued · held: goal g3 paused` — rather than a place it will not take. */
export const heldLine = (why: string): string => `${QUEUED}held: ${why}`;
/** What `heldLine` held a row for, read back by the file that writes it (`harness/row-wait.ts`); null for any other line. */
export const heldOf = (line: string): string | null => (line.startsWith(`${QUEUED}held: `) ? line.slice(`${QUEUED}held: `.length) : null);
/** A start held because every one of Briefy's doors is taken (`workers/env.ts doorsFull`), its row naming who holds
 *  them by pid: `queued · waits for a door · all taken, held by pid 412 ×200, pid 77 ×56`. */
const DOOR_WAIT = `${QUEUED}waits for a door · all taken, held by `;
export const doorLine = (holders: string): string => `${DOOR_WAIT}${holders}`;
/** What holds a waiting row, read back by the file that writes it, for a row with room for the reason alone: the line
 *  without its rank, its place and the word `slowed`; '' for a line that is not a queued row's. */
export const holderOf = (line: string): string => {
  if (!line.startsWith(QUEUED)) return '';
  if (line.startsWith(DOOR_WAIT)) return 'waits for a door';
  if (heldOf(line) !== null) return line.slice(QUEUED.length);
  const rank = Object.values(RANK_SAID).find((said) => line.startsWith(`${QUEUED}${said} · `));
  const said = line.slice(QUEUED.length + (rank === undefined ? 0 : `${rank} · `.length));
  const at = said.indexOf(FOR_A_SLOT);
  const holder = at < 0 ? said : said.slice(at + FOR_A_SLOT.length);
  return holder.startsWith(SLOWED) ? holder.slice(SLOWED.length) : holder;
};
/** The same line without its shares: two lines alike but for how full a plan or the memory is name the same hold, so a
 *  reading that only moved writes no row (`harness/gate.ts`). */
export const holdIn = (line: string): string => line.replace(/\d{1,3}%/gu, '%');
/** Which admission hold a `queuedLine` (or a `doorLine`) names, read back by the file that writes it: the semaphore's own word for it. */
export const blockedOf = (line: string): 'memory' | 'here' | 'door' | '' => {
  if (line.startsWith(DOOR_WAIT)) return 'door';
  if (line.includes(' · memory budget in use') || line.includes(' · slowed: memory ')) return 'memory';
  return line.endsWith(' running here') ? 'here' : '';
};

/** What a goal and a day may spend here. Its own line because the front's state carries it too (2026-10-01): a
 *  question about the budget reaches the model, which had nothing to read it from. */
const ceilingsLine = (v: { readonly limits: Limits; readonly note: string }): string =>
  `ceilings · ${usd(v.limits.goalUsd)} a goal · ${usd(v.limits.dayUsd)} a day${v.note === '' ? '' : ` · ${v.note}`}`;

/** Every limit as it stands, for `/status`: the numbers, what the owner's settings set, and the machine's own answer. */
export const limitLines = (v: { readonly limits: Limits; readonly note: string; readonly settings: LimitPatch }): readonly string[] => {
  const l = v.limits;
  const said = limitSaid(v.settings);
  return [
    `limits · ${plural(l.workers, 'worker')} at once · ${plural(l.here, 'worker')} in this repo · ${plural(l.spares, 'warm spare')}${l.fanOut >= KILL.fanOut ? '' : l.fanOut === 0 ? ' · no sub-agents' : ` · ${plural(l.fanOut, 'sub-agent')} a worker`}`,
    ceilingsLine(v),
    ...(said === '' ? [] : [`set by you: ${said}`]),
  ];
};
