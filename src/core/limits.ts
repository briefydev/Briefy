// The six limits, as the owner's numbers rather than as constants (P14). They existed — six tasks at once for
// the whole daemon, one warm spare, three sub-agents, twelve legs, five dollars a goal, twenty-five a day — and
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
import type { Rank } from './semaphore.js';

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
  /** Checkpoints a task may take before it is stopped. */
  readonly legs: number;
  /** A goal's own spend, where a vendor reports one. **Reported, not set here** (P12): the floors enforce it
   *  and a `spend up to $N a goal` rule raises it, so `limitsSchema` does not accept it — a number in a file
   *  that nothing holds a goal to is worse than no number. */
  readonly goalUsd: number;
  /** Everything this daemon runs in a day. */
  readonly dayUsd: number;
  /** Weighted tokens one request may spend: a line you typed and every task, review, fix and call it leads to
   *  (`harness/request-room.ts`), in the unit a task's budget counts (`harness/spend.ts spentOf`) — a lone task's request,
   *  and a goal's. Fixed on a request at its first admission, so a change here holds the requests made after it. */
  readonly taskRequestTokens: number;
  readonly goalRequestTokens: number;
  /** The cores one task's processes may hold for ten minutes before it is paused (`harness/cpu-budget.ts`). */
  readonly workerCores: number;
  /** Starts that may wait for a slot at once, across every repo (`core/semaphore.ts`): past it a new build start is
   *  refused, said why. The daemon's alone, as `workers` is: a repo has no queue of its own (`harness/limits.ts`). */
  readonly queued: number;
};

export type LimitName = keyof Limits;

export type LimitPatch = Partial<Limits>;

/** The fields a **file** may write. `goalUsd` is not one of them: the floors enforce it and a rule raises it
 *  (P12), so a number here would be a ceiling nothing holds a goal to. */
export const WRITABLE: readonly Exclude<LimitName, 'goalUsd'>[] = ['workers', 'here', 'spares', 'fanOut', 'legs', 'dayUsd', 'taskRequestTokens', 'goalRequestTokens', 'workerCores', 'queued'];

/** The share of the machine's cores one task's processes may hold for long (`workerCores`). */
const CORE_SHARE = 0.5;

export const DEFAULT_LIMITS: Limits = {
  workers: KILL.wipLimit,
  here: KILL.wipLimit,
  spares: WORKER.poolSize,
  fanOut: KILL.fanOut,
  legs: KILL.maxLegs,
  goalUsd: BUDGET.perGoalUsd,
  dayUsd: BUDGET.perDayUsd,
  taskRequestTokens: BUDGET.perTaskRequestTokens,
  goalRequestTokens: BUDGET.perGoalRequestTokens,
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
    legs: z.number().int().positive(),
    dayUsd: z.number().positive(),
    taskRequestTokens: z.number().int().positive(),
    goalRequestTokens: z.number().int().positive(),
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

/** How the count is made (scale step 5, `scale.countFollowsMemory`): `fixed`, as before — the default six, under memory and
 *  cores−1; `memory` — the byte budget alone: the RAM share over one worker's weight. Running checks book separately. */
export type Count = 'fixed' | 'memory';

/** The bytes every worker and every check on this machine share, whichever repo runs them: the same half of its
 *  RAM `machineHolds` divides, held as one budget in the daemon's one semaphore (`core/semaphore.ts`). */
export const machineBytes = (m: Machine): number => Math.floor(m.totalBytes * RAM_SHARE);

/** The worker cores, leaving the daemon its own, and never preventing one worker from making progress. */
export const machineCores = (m: Machine): number => Math.max(1, m.cores - CORES_KEPT);

/** How many workers this machine can really hold at once: memory and cores, the smaller of the two. Never zero
 *  — a machine that can hold no worker at all cannot run Briefy, and answering 0 would turn a tight laptop into
 *  a daemon that queues for ever rather than one that is slow. */
export const machineHolds = (m: Machine, o: { readonly count?: Count } = {}): number =>
  Math.max(1, Math.min(Math.floor(machineBytes(m) / startBytes(m.workerBytes)), o.count === 'memory' ? Number.POSITIVE_INFINITY : machineCores(m)));

/** What one worker's checks hold at their peak, **measured** (S196): eslint alone held 650 MB on the owner's 16 GB Mac
 *  while four workers ran, and took it to critical memory twice in an hour… */
const CHECK_MB = 650;
export const CHECK_BYTES = CHECK_MB * MB;
// …until this machine has weighed one of its own checks: the heaviest process tree a check ran here
// (`harness/check-lane.ts`) replaces the constant from then on, as a weighed spare replaces WORKER_BYTES.

/** What one start reserves of `machineBytes`: its worker weighed here (P15), else the measured constant.
 *  Checks book their own weighed bytes in the existing check lane, only while running. */
export const startBytes = (workerBytes?: number): number => workerBytes ?? WORKER_BYTES;

/** What one heavy check may take (`workers/env.ts checkEnv`): a heap in megabytes, and the threads its pools may run.
 *  The heap is each node process's own ceiling, so a runaway dies rather than takes the machine; a check lane books
 *  its weighed tree, never this ceiling.
 *  The machine-wide check queue (`harness/check-lane.ts`) runs as many at once as the cores the daemon leaves hold. */
export const CHECKS = { heapMb: 2048, threads: 2 } as const;

/** How many heavy checks this machine runs at once: the cores the daemon leaves, at `CHECKS.threads` each, never none. */
export const checkLanes = (cores: number): number => Math.max(1, Math.floor((cores - CORES_KEPT) / CHECKS.threads));

/** **The speed plan's phase budgets** (principle 5, 2026-10-27): one task check run, `task.verifying` to its
 *  `task.verified`, and one review. `harness/phase-watch.ts` files a cause for a phase over its budget; a task check's
 *  nearby tests are picked to fit inside its run (`scripts/near.mts`). */
export const SPEED = { checksMinutes: 3, reviewMinutes: 2 } as const;

/** The owner asked for more than the machine holds: keep ours, and say both numbers (the addendum, 17:03).
 *  '' when what was asked for fits, because there is nothing to report then. */
export const holdsNote = (asked: number, holds: number): string =>
  asked <= holds ? '' : `you asked for ${String(asked)}; this machine holds about ${String(holds)} at once — the rest queue`;

export type LimitSources = {
  /** `config.json`: the daemon's own, for every repo on it. */
  readonly global: LimitPatch;
  /** This repo's `.briefy.json`: what the team ships with the checkout. */
  readonly repo: LimitPatch;
  /** What the owner's own standing rules compile to. A rule is **global memory** (A7: rules, feedback and who
   *  you are are not one repo's), so it is the owner's standing word wherever a repo has not said otherwise —
   *  above the config file, and below a repo's own declaration, which is about that repo and nothing else. */
  readonly rules: LimitPatch;
  readonly machine: Machine;
  /** How the count is made where nothing asked for one (`Count`). */
  readonly count?: Count;
};

/** The four sources folded into one answer — the defaults, then the daemon's config, then the owner's standing
 *  rules, then this repo's own declaration — with the machine's ceiling applied last, because it is the only one
 *  of the five that is not an opinion. `here` follows `workers` unless something asked for it by name,
 *  otherwise raising the daemon's limit to 20 would leave every repo silently capped at the old six. */
export const resolveLimits = (s: LimitSources): Limits => {
  const holds = machineHolds(s.machine, { count: s.count ?? 'fixed' });
  // Following memory, the default is what the machine holds: a number asked for — the config, a rule, the repo — still wins.
  const base = s.count === 'memory' ? { ...DEFAULT_LIMITS, workers: holds, here: holds } : DEFAULT_LIMITS;
  const asked: Limits = { ...base, ...s.global, ...s.rules, ...s.repo };
  const workers = Math.min(asked.workers, holds);
  const named = s.repo.here ?? s.rules.here ?? s.global.here ?? null;
  return { ...asked, workers, here: Math.min(named ?? workers, workers) };
};

const TENS: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

// **A limit is said, never mentioned** (row 41). Read anywhere in a row, "up to N … workers" made a note a limit: "the
// bot ran up to 9 workers at once" set the fleet to 9. So a limit is read the way the push leave and the spend lift are
// (`memory/rules.ts`): an order or a leave about the fleet, said whole — "run up to 9 workers at once", "you may run 9
// workers", "limit workers to 4" — or as the owner's short forms say it, the count alone: "up to 8 in parallel". A
// statement names its subject first, "the bot ran …", "CI runs …", and is never one.

/** The leave said before the order: "you may run 9 workers". */
const MAY = String.raw`(?:(?:you|we)\s+(?:may|can)\s+)?`;
/** The order: "run at most 3", "keep it to 2". */
const ORDER = String.raw`(?:run|use|keep|allow|start|spawn)\s+(?:it\s+to\s+)?`;
/** …or what is limited first, then the count: "limit workers to 4", "cap it at 4". */
const CAP = String.raw`(?:limit(?:ed)?|cap(?:ped)?)\s+(?:(?:it|them|workers?|agents?|tasks?)\s+)?(?:to|at)\s+`;
/** "at most 3", "no more than 3", "up to 8", "max 4", "only 2". */
const BOUND = String.raw`(?:at\s+most|no\s+more\s+than|up\s+to|max(?:imum)?(?:\s+of)?|only)\s+`;
/** A quantity the owner wrote, in digits or in words. */
const COUNT = String.raw`(\d{1,3}|${Object.keys(TENS).join('|')})\b`;
/** What runs, and where and how — "workers here", "in parallel on this project" — and nothing else after it. Three
 *  of where and how is the most a limit says, so a row of thousands is read as none in a few steps. */
/** …across every repo the daemon serves, said outright (S198): "run at most 2 workers globally". */
const EVERYWHERE = String.raw`globally|in\s+total|overall|across\s+(?:all|every)\s+(?:repos?|repositories|projects?)`;
const RUNS = String.raw`(?:\s+(?:workers?|agents?|tasks?))?(?:\s+(?:here|(?:in|on|for)\s+this\s+(?:repo|repository|project|folder)|at\s+(?:once|a\s+time)|in\s+parallel|concurrently|simultaneously|${EVERYWHERE})){0,3}`;
const LIMIT = new RegExp(String.raw`^(?:(?:always|please)\s+)?(?:${MAY}${ORDER}(?:${BOUND})?|${CAP}|${BOUND})?${COUNT}${RUNS}[.!]*$`, 'iu');
/** The owner's shortest form, the field and its number: "workers 2", "here 2" (S198). */
const SHORT = new RegExp(String.raw`^(workers|here)\s+${COUNT}[.!]*$`, 'iu');
const GLOBAL = new RegExp(String.raw`\b(?:${EVERYWHERE})\b`, 'iu');
/** How long a rule holds, said before it: "until the owner says otherwise," — no condition of the limit (S198). */
const LEAD_IN = /^(?:until\s+(?:the\s+owner|i|we|you\s+hear)\s+(?:says?\s+)?otherwise|from\s+now\s+on|for\s+now|going\s+forward)\s*,?\s*/iu;
/** Where one limit of a line that says several ends: "… globally and at most 2 here: workers 2, here 2". */
const CLAUSE = /[:;,]|\band\b/iu;
/** …of a thing that runs at the same time as another. Both halves are required: "up to 8" is no worker limit, and a
 *  line that says "workers" without a number is not one either. */
const PARALLEL = /\b(?:workers?|agents?|tasks?|in parallel|at once|at a time|concurrent(?:ly)?|simultaneous(?:ly)?)\b/iu;
/** …in this repo rather than on the whole daemon. */
const HERE = /\b(?:here|this\s+(?:repo|repository|project|folder))\b/iu;

const countOf = (word: string | undefined): number | null => {
  const said = word?.toLowerCase() ?? '';
  const n = TENS[said] ?? Number(said);
  return said !== '' && Number.isInteger(n) && n > 0 ? n : null;
};

/** One limit said whole: an order or a leave, or the short form. */
const clauseLimit = (clause: string): LimitPatch | null => {
  const short = SHORT.exec(clause);
  const s = countOf(short?.[2]);
  if (s !== null) return short?.[1]?.toLowerCase() === 'here' ? { here: s } : { workers: s };
  const n = countOf(LIMIT.exec(clause)?.[1]);
  if (n === null || !PARALLEL.test(clause)) return null;
  return HERE.test(clause) ? { here: n } : { workers: n };
};

/** Two readings of one line, or null where they give one field two numbers: such a line sets neither. */
const joined = (a: LimitPatch | null, b: LimitPatch | null): LimitPatch | null => {
  if (a === null || b === null) return null;
  const clash = (['workers', 'here'] as const).some((k) => a[k] !== undefined && b[k] !== undefined && a[k] !== b[k]);
  return clash ? null : { ...a, ...b };
};

/** **A line that says several limits** (S198): "until the owner says otherwise, run at most 2 workers globally and at
 *  most 2 workers in this repo: workers 2, here 2" read null whole, so it was kept as advice and no cap held. Read
 *  clause by clause, it is a limit only when **every** clause is one — a line with any other word in it stays what it
 *  was, so a statement never becomes a limit by having a comma. */
const clausesOf = (rule: string): readonly string[] => rule.replace(LEAD_IN, '').split(CLAUSE).map((c) => c.trim()).filter((c) => c !== '');
const clausesLimit = (rule: string): LimitPatch | null => {
  const clauses = clausesOf(rule);
  return clauses.length === 0 ? null : clauses.map(clauseLimit).reduce<LimitPatch | null>(joined, {});
};

/** **The hook P11's rule grammar needs** (P14): one standing rule's text → the limit it sets, or null. "run at
 *  most 3 workers here", "up to 8 in parallel", "one at a time on this project" are the owner's own forms.
 *
 *  **Money is deliberately not here.** `spend up to $100 a goal` and `… a day` are P12's lift grammar
 *  (`memory/rules.ts` `liftOf`), which the floors already enforce — a second reading of one sentence is how two
 *  surfaces come to disagree about one ceiling (R7). `harness/limits.ts` folds those lifts in rather than
 *  re-parsing them. Reading is all this does: where a rule is stored, and how the owner is told it was kept,
 *  belongs to `memory/rules.ts` and `memory/ratchet.ts`, which this never touches. */
export const limitOfRule = (text: string): LimitPatch | null => {
  const rule = text.trim();
  return clauseLimit(rule) ?? clausesLimit(rule);
};

/** A rule as the daemon's own cap reads it: its words, whether it is kept for every repo (A7), and whether the owner
 *  said it in their own words (`memory/curator.ts ownSource`) rather than an import or a worker. */
export type FleetRule = { readonly text: string; readonly everywhere: boolean; readonly own: boolean };

/** **The daemon's own count in a rule** (S198), or null: what `workers` a rule sets across every repo, not one. Only the
 *  owner's own words set it — a line imported from a repo's files, or one a worker inferred, never does. A rule kept
 *  everywhere says it plainly (A7); a rule kept for one repo says it only where it says so — "globally", or a count
 *  beside its own `here` — since a repo's plain count is read as its own (`harness/limits.ts repoScoped`). */
export const fleetCountOf = (rule: FleetRule): number | null => {
  const p = limitOfRule(rule.text);
  const workers = p?.workers ?? null;
  return workers !== null && rule.own && (rule.everywhere || p?.here !== undefined || GLOBAL.test(rule.text)) ? workers : null;
};

/** **The daemon's count from every rule it keeps** (S198), over `asked` — the config file's or the default — or none.
 *  The newest rule for every repo wins, as any setting does: one kept everywhere, or one whose own words say so —
 *  "globally", wherever it was kept (scale step 5: the owner's "9 workers globally", kept for one repo, could only lower
 *  the count, and the fleet stayed at 6). Any other count kept for one repo may only **lower** it. */
export const fleetWorkersOf = (rules: readonly FleetRule[], asked: number): LimitPatch => {
  const counts = rules.flatMap((rule) => {
    const n = fleetCountOf(rule);
    return n === null ? [] : [{ n, everywhere: rule.everywhere || GLOBAL.test(rule.text) }];
  });
  if (counts.length === 0) return {};
  const set = counts.filter((c) => c.everywhere).at(-1)?.n ?? asked;
  return { workers: Math.min(set, ...counts.filter((c) => !c.everywhere).map((c) => c.n)) };
};

/** **A line that means a worker limit** (S198): a clause of it reads as one — "run at most 3 workers". One that means a
 *  limit and reads as none as a whole is refused out loud (`memory/curator.ts`), never kept as advice that holds nothing
 *  while the ack seems to agree. A count merely beside workers — "use 2 agents for every review", "the bot ran up to 9
 *  workers at once" — means no limit, and stays the rule it is. */
export const limitMeant = (text: string): boolean => clausesOf(text.trim()).some((c) => clauseLimit(c) !== null);

/** Every limit the owner's rules set, most recent rule last so the newest wins. */
export const limitsOfRules = (texts: readonly string[]): LimitPatch =>
  texts.reduce<LimitPatch>((patch, text) => ({ ...patch, ...limitOfRule(text) }), {});

const USD_DECIMALS = 2;
const usd = (n: number): string => `$${Number.isInteger(n) ? String(n) : n.toFixed(USD_DECIMALS)}`;

/** What a rule that set a limit is worth saying back — `at most 3 workers at once`. The repo it holds for is
 *  the ack's to name, not this line's (`memory/rules.ts` `ackFor`: "kept for F_0: …"). */
export const limitSaid = (p: LimitPatch): string =>
  [
    p.workers === undefined ? '' : `at most ${plural(p.workers, 'worker')} at once`,
    // Beside the daemon's own count, the repo's says where it holds, or the two read as one said twice (S198).
    p.here === undefined ? '' : `at most ${plural(p.here, 'worker')} ${p.workers === undefined ? 'at once' : 'here'}`,
    p.spares === undefined ? '' : `${plural(p.spares, 'warm spare')} per adapter`,
    p.fanOut === undefined ? '' : p.fanOut === 0 ? 'no sub-agents' : `at most ${plural(p.fanOut, 'sub-agent')} per worker`,
    p.legs === undefined ? '' : `at most ${plural(p.legs, 'leg')} a task`,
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
const RANK_SAID: Readonly<Record<Rank, string>> = { first: 'put first by you', heal: 'fixes a red branch', review: 'review', build: 'build' };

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
  if (why !== undefined) return `slowed: ${why}`;
  return kind === 'cpu' ? 'slowed: CPU budget in use' : 'memory budget in use';
};

/** A slowing reason the row held by `blocked` names: a login's ceiling only on the row the login holds, never on one the
 *  count holds; memory and CPU only where no hold was read (they name themselves through `budgetWait`). */
const holdsThis = (why: string, blocked: 'memory' | 'cpu' | 'count' | 'here' | 'login' | '' | undefined): boolean => {
  if (blocked === 'login' || isLoginWhy(why)) return blocked === 'login' && isLoginWhy(why);
  return blocked === undefined || (!why.startsWith('memory ') && !why.startsWith('CPU '));
};

export const queuedLine = (o: {
  readonly here: { readonly running: number; readonly limit: number };
  readonly all: { readonly taken: number; readonly limit: number };
  readonly place: number;
  /** How many workers this machine holds at once (`machineHolds`): the daemon's limit when that is the one in the way. */
  readonly holds: number;
  /** Why starts are slowed (`core/pressure.ts`), or '': a fourth holder, raised by nothing the owner sets — it eases
   *  as the plan's pace or the machine's load does. */
  readonly slowed?: string;
  /** The rank it waits in (S58, `core/semaphore.ts RANKS`): said first, so a row behind a heal reads why it is. */
  readonly rank?: Rank;
  /** The semaphore's actual admission hold for this waiter, rather than a guess from the displayed count. */
  readonly blocked?: 'memory' | 'cpu' | 'count' | 'here' | 'login' | '';
}): string => {
  const head = `${QUEUED}${o.rank === undefined ? '' : `${RANK_SAID[o.rank]} · `}`;
  if (o.blocked === 'cpu' || o.blocked === 'memory') return `${head}${placeSaid(o.place)} for a slot · ${budgetWait(o.blocked, o.slowed)}`;
  if (o.here.running >= o.here.limit && o.here.limit < o.all.limit) return `${head}${String(o.here.running)} of ${String(o.here.limit)} running here`;
  const slowed = (o.slowed ?? '').split(', ').filter((why) => holdsThis(why, o.blocked)).join(', ');
  const holder = slowed !== '' ? `slowed: ${slowed}` : o.all.limit >= o.holds ? `this machine holds ${String(o.holds)}` : `${String(o.all.taken)} of ${String(o.all.limit)} running`;
  return `${head}${placeSaid(o.place)} for a slot · ${holder}`;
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
/** Which admission hold a `queuedLine` (or a `doorLine`) names, read back by the file that writes it: the semaphore's own word for it. */
export const blockedOf = (line: string): 'memory' | 'here' | 'door' | '' => {
  if (line.startsWith(DOOR_WAIT)) return 'door';
  if (line.includes(' · memory budget in use') || line.includes(' · slowed: memory ')) return 'memory';
  return line.endsWith(' running here') ? 'here' : '';
};

/** Every limit as it stands, for `/status`: the six numbers, what a rule of the owner's set, and the machine's
 *  own answer where it differs from what was asked for. This is where a limit written as a rule is **read back**
 *  today — the ack that says `kept for F_0: …` is the rules grammar's, and `limitSaid` is the line it needs. */
/** What a goal and a day may spend here. Its own line because the front's state carries it too (2026-10-01): a
 *  question about the budget reaches the model, which had nothing to read it from. */
export const ceilingsLine = (v: { readonly limits: Limits; readonly note: string }): string =>
  `ceilings · ${usd(v.limits.goalUsd)} a goal · ${usd(v.limits.dayUsd)} a day${v.note === '' ? '' : ` · ${v.note}`}`;

export const limitLines = (v: { readonly limits: Limits; readonly note: string; readonly rules: LimitPatch }): readonly string[] => {
  const l = v.limits;
  const said = limitSaid(v.rules);
  return [
    `limits · ${plural(l.workers, 'worker')} at once · ${plural(l.here, 'worker')} in this repo · ${plural(l.spares, 'warm spare')} · ${l.fanOut === 0 ? 'no sub-agents' : `${plural(l.fanOut, 'sub-agent')} a worker`} · ${plural(l.legs, 'leg')} a task`,
    ceilingsLine(v),
    ...(said === '' ? [] : [`kept from your rules: ${said}`]),
  ];
};
