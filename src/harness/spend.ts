import { stopWords } from '../core/words.js';
import { EXCLUSIVE_INPUT_WORKERS } from '../workers/adapter.js';
import { USAGE_UNFINISHED } from '../memory/invocation-usage.js';
import { beginRetryDispatch } from './retry-limits.js';
// What something cost, in tokens, off the **ledger** (M17 E6). Every model call this daemon makes writes a usage
// row — the front's asides, the supervisor's expansion, every worker leg — so the ledger is the only place that
// can answer "what did this cost" on a plan login, where no vendor prices anything at all.
//
// Not off the board: a task row carries the last context reading a worker reported, which is a gauge and not a
// total. It falls back to nothing on a rotation, and a task that ran eight legs shows the eighth. A ceiling
// compared against that number is a ceiling that rises and falls on its own.
import { BUDGET } from '../core/budgets.js';
import { unknownNativeUsage } from '../core/native-usage.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Limits } from '../core/limits.js';
import { taskRows, type Store, type TaskRow, type UsageRow } from '../memory/store.js';
import { cachedInputRatio } from '../providers/models.js';
import type { Usage } from '../providers/types.js';
import { adapterOfRow, billedAKey } from './key-spend.js';
import { parseSpec } from './spec.js';
import { callsUnreported, inputSide, usageTotals, type Sample, type SampleKey, type UsageRead, type UsageTotals } from './spend-usage.js';
import { CAP_HANDOFF, createWatch, reached, type Before, type Spent, type TaskWatch } from './watch.js';
import { carriesOn } from './goal-block.js';
import { pausedOutcome, type Leg, type Progress, type TaskRunnerOptions } from './legs.js';
import { callsToday, type SpendDispatch } from './spend-reservations.js';
import { taskStopReason } from './task-stop.js';
import { legDispatched, legEnded } from './legs-usage.js';

const MS_PER_DAY = 86_400_000;
const KILO = 1000;

/** Admission must distinguish missing evidence from an empty ledger. A native receipt retains inclusive input, so full
 * input weight bounds an unknown cache split. Headless workers on exclusive-input counts may omit cached tokens
 * entirely; those cannot authorize more spending. */
/** **A call's issue as a person reads it** (the first-time walk, 2026-11-28): its words, never its id — a hold's reason
 *  and a report's usage line named `<a raw call id>: …`. The calls that only never said their usage are a count; one
 *  with words of its own (a retry no one numbered) keeps them, once. */
const callsSaid = (issues: readonly string[]): readonly string[] => {
  const words = issues.map((issue) => issue.slice(issue.indexOf(': ') + ': '.length));
  const silent = words.filter((w) => w === USAGE_UNFINISHED).length;
  return [...(silent === 0 ? [] : [callsUnreported(silent)]), ...new Set(words.filter((w) => w !== USAGE_UNFINISHED))];
};

export const allowanceRows = (store: Store, filter: { readonly taskId?: string; readonly since?: number }): Result<readonly UsageRow[], Error> => {
  const rows = store.usage(filter);
  if (!rows.ok) return rows;
  const issues = store.nativeUsageIssues(filter), invocations = store.invocationIssues({ ...filter, allowReservedPending: true });
  if (!issues.ok) return issues;
  if (!invocations.ok) return invocations;
  // A lost count or starting counter stays visible in usageOf and charged to the closed unknown reservation.
  // It is not unreadable storage: the next leg may use only the request's remaining room (decision 20).
  const held = issues.value.filter((issue) => !unknownNativeUsage(issue));
  if (held.length > 0) return err(new Error(`native usage is incomplete: ${held.join('; ')}`));
  const unknown = [...callsSaid(invocations.value), ...rows.value.filter((row) => row.cacheKnown === false && row.path === 'worker' && EXCLUSIVE_INPUT_WORKERS.includes(adapterOfRow(row))).map((row) => `worker ${row.workerId} has incomplete cache usage`)];
  return unknown.length === 0 ? rows : err(new Error(`usage is incomplete: ${unknown.join('; ')}`));
};
export const allowanceUnavailable = (error: Error): string => `spend allowance unavailable: ${error.message}; restore readable, complete usage before resuming`;

/** A check's leg may draw its request's delivery reserve (`spend-reservations.ts drawsReserve`). */
const checking = (p: Pick<Progress, 'role'>, dispatch: SpendDispatch): SpendDispatch => (p.role === TESTER_LEG ? { ...dispatch, delivery: true } : dispatch);
/** Keep durable stop refusal first; a spend hold cannot revive a stopped attempt. */
export const workerDispatchHold = (o: Pick<TaskRunnerOptions, 'store' | 'spendAllowed'>, p: Progress, dispatch: SpendDispatch): string => {
  const stopped = taskStopReason(o.store, p.taskId, p.stopRevision);
  if (stopped !== '') return stopped;
  if (o.spendAllowed !== undefined) { const held = beginRetryDispatch(o.store, p.taskId); if (held !== '') return pausedOutcome(held); }
  const held = o.spendAllowed?.(p, checking(p, dispatch)) ?? '';
  if (held === '') legDispatched(p, dispatch.dispatchId);
  return held;
};

/** **Each call of a route that bounds its calls** (`workers/raw.ts`) is asked of the gate before it is sent, at its
 *  most tokens, as its leg was (`spend-reservations.ts callFit`). The first refusal stands: no later call is sent, and
 *  the leg ends paused on it, its work kept (`refused`, read as the leg's admission). */
export const callRoom = (o: Pick<TaskRunnerOptions, 'spendAllowed'>, p: Progress, dispatch: SpendDispatch): { readonly check: (tokens: number) => string; readonly refused: () => Pick<Leg, 'admission'> } => {
  let refused = '';
  return {
    check: (tokens) => { if (refused === '') refused = o.spendAllowed?.(p, { ...checking(p, dispatch), call: tokens }) ?? ''; return refused; },
    refused: () => (refused === '' ? {} : { admission: refused }),
  };
};

/** End-of-stream only triggers a proof lookup; it is never evidence that usage is complete. */
export const dispatchEnded = (o: Pick<TaskRunnerOptions, 'spendSettled'>, p: Progress, dispatch: SpendDispatch): void => { legEnded(p); o.spendSettled?.(p, dispatch); };

/** A refused dispatch is not a work leg or a missing worker report. User cancellation retains precedence. */
export const refusedWorkerAdmission = (leg: Leg, killed?: string): Result<never, string> | null => killed !== undefined ? err(stopWords(killed, `killed by you: ${killed}`)) : leg.admission === undefined ? null : err(leg.admission);

/** Tokens as a developer says them: `1200k`, not `1_234_567`. */
const thousands = (n: number): string => `${String(Math.round(n / KILO))}k`;

/** The tokens a turn's usage spent on its way in, summed over every request the turn made — the reading
 *  `KILL.maxTaskTokens` was measured on (a live task killed at 3,081,175 on 2026-09-13).
 *
 *  **Whichever way the vendor counts its cache.** One vendor's `input` is the uncached part and its cache read is
 *  beside it; the other's `input` already includes what was read from cache (R20 review of this change: summing
 *  both counted the second vendor's cached tokens twice and killed at half the real spend). The input side of a
 *  turn is at least the larger of the two and at most their sum, so the budget takes the larger: exact for the
 *  inclusive count, and short only by the uncached input on the other — under one percent of the runaway leg
 *  measured, and the same absolute shortfall once the reads are weighted below.
 *
 *  **Spend, not context** (R20 pass 8, B6; ruled by the lane lead). When the stream began reporting the last
 *  request's context rather than the turn's summed input, the task budget kept summing that: twelve legs of a
 *  200k window can never reach 3,000,000, so the leg cap always fired first and the budget meant nothing on any
 *  model that size. The budget bounds what a task *costs*, and the gauge bounds how big one session grows — two
 *  readings of the same usage event, kept apart here.
 *
 *  **Paid for, not read** (row 19, 2026-09-16). A worker re-reads its whole context from the cache on every tool
 *  turn, and the vendor bills that read at a fraction of an uncached token (`providers/models.ts`
 *  `cachedInputRatio` — a tenth across the table today). Counted at full weight, a healthy 50k-context worker
 *  "spent" 3,488,179 tokens in seventy honest turns and was killed at the 3M budget for money it never paid. So
 *  the cached part of the input side is taken at `cacheRatio`, and the full-weight sum rides beside it as `raw`
 *  for the ledger and the kill line: two readings of one event, neither of them invented. */
export const spentOf = (u: Usage, cacheRatio: number): Spent => {
  const raw = inputSide(u);
  return { raw, weighted: raw - u.cacheRead * (1 - cacheRatio), cacheRatio };
};

/** What these rows spent, read as the task kill reads a leg (`spentOf`, task row 75): the input side once, whichever
 *  way the vendor counts its cache, a cache read at what it is billed — the table's typical weight, since a ledger
 *  row names no model. Summed whole, the goal and day lines were the bug the task kill had fixed on 2026-09-16: a
 *  healthy goal "spent" 13.8M, Codex's cache was counted twice, and the day's line parked three tasks of a plan's
 *  day nobody paid for (2026-09-25). One reading of what a task, a goal and a day spent, so their lines nest. */
export const spentTokens = (store: Store, filter: { readonly taskId?: string; readonly since?: number }, counts: (r: UsageRow) => boolean = () => true): number => {
  const rows = store.usage(filter);
  const ratio = cachedInputRatio(null);
  return rows.ok ? rows.value.filter(counts).reduce((n, r) => n + spentOf(r, ratio).weighted, 0) : 0;
};

/** **Every token these tasks were billed for, the four kinds whole** — input, output, cache read, cache write, as the
 *  ledger keeps them and a task's usage lines say them (`spend-usage.ts usageTotals`): what a review round says it has
 *  spent so far (`review-rounds.ts`). No limit reads it: a request's allowance is weighted (`request-room.ts`). */
export const tokensBilled = (store: Store, taskIds: readonly string[]): number =>
  taskIds.reduce((n, taskId) => {
    const rows = store.usage({ taskId });
    return rows.ok ? rows.value.reduce((m, r) => m + r.input + r.output + r.cacheRead + r.cacheWrite, n) : n;
  }, 0);

/** A share of what a task cost: which leg spent it, and how much. First-seen order, so a split reads in the
 *  order the work happened — the tester before the builder before the fix. */
export type Share = { readonly role: string; readonly costUsd: number };

/** The word a share wears when the ledger has none: a row written before the column existed, or a call nobody
 *  named a role for. Never blank on a screen — an unlabelled number beside a labelled one reads as a total. */
const UNNAMED = 'worker';

/** What a reader is handed when it asks what a task cost: the task's own total, its split by leg, what each
 *  review of it cost on its own row, and its tokens by kind and model (`taskCost` below fills it,
 *  `ui/review-wire.ts costResult` parses it). `usage` is `failed` where the ledger could not be summed. */
export type TaskCost = { readonly costUsd: number; readonly shares: readonly Share[]; readonly reviews: readonly { readonly taskId: string; readonly costUsd: number }[]; readonly usage: UsageRead };

/** **The ledger's rows under one filter, summed by kind and model** (the 2026-10-16 usage accounting), with their
 *  tool calls and cache hits: a task's, or a day's from `dayStart`. A ledger that cannot be read is the error,
 *  said — never a total of nothing. */
const accountingIssues = (store: Store, filter: { readonly taskId?: string; readonly since?: number }): Result<readonly string[], Error> => {
  const native = store.nativeUsageIssues(filter), invocations = store.invocationIssues(filter);
  if (!native.ok) return err(new Error(`native accounting could not be read: ${native.error.message}`));
  if (!invocations.ok) return err(new Error(`invocation accounting could not be read: ${invocations.error.message}`));
  return ok([...native.value, ...callsSaid(invocations.value)]);
};
export const usageOf = (store: Store, filter: { readonly taskId?: string; readonly since?: number }): Result<UsageTotals, Error> => {
  const rows = store.usage(filter);
  if (!rows.ok) return rows;
  const total = usageTotals(rows.value), issues = accountingIssues(store, filter);
  if (!total.ok) return total;
  if (!issues.ok) return ok({ ...total.value, incomplete: issues.error.message });
  const why = [...issues.value, ...(total.value.incomplete === undefined ? [] : [total.value.incomplete])];
  return ok(why.length === 0 ? total.value : { ...total.value, incomplete: why.join('; ') });
};

/** The tests-first leg (`tester.ts`), and a review that ran as one call rather than a session (`review-call.ts`).
 *  Named here beside `Share` because the writer and the reader must spell them the same: a vocabulary written
 *  twice is how a word comes back that no reader counted (`severity.ts`, T57 row 1). */
export const TESTER_LEG = 'tester';
export const REVIEW_LEG = 'review';
/** The worker id every call made **outside a session** is booked under — the front's asides and the one-call
 *  review among them. One spelling, because two files write this row and one reads it back. */
export const ASIDE = 'aside';

/** The role a task's own worker wears: `builder` where it writes code, and the mode's own word where the work
 *  *is* the mode — a `review` task's session spends as `review`, an `investigate` as `investigate`. */
export const legForMode = (mode: string): string => (mode === 'implement' ? 'builder' : mode);

/** **What a task spent before this run** (Dependable, part 15): the `legs` its row holds, and its ledger's rows read as
 *  its watch read them live — each turn at the cache weight of the model that served it (`legs.ts`), the tester's
 *  leg left out as it is from the budget (`tester.ts write`). A ledger that cannot be read is the error, never a
 *  task that starts again from nothing. A heal and the request that found it share that request's allowance, not a
 *  task's (`request-room.ts`, 2026-11-16): a task's caps stay its own runaway guards, so no other task's spend is here. */
export const spentBefore = (store: Store, taskId: string, legs: number): Result<Omit<Before, 'kept'>, Error> => {
  const rows = allowanceRows(store, { taskId });
  if (!rows.ok) return err(rows.error);
  const spent = rows.value.filter((r) => r.path === 'worker' && r.role !== TESTER_LEG).map((r) => spentOf(r, cachedInputRatio(r.model === '' ? null : r.model)));
  return ok({ legs, weighted: spent.reduce((n, s) => n + s.weighted, 0), raw: spent.reduce((n, s) => n + s.raw, 0) });
};

/** **A run's watch, started from what the task spent before it** (`spentBefore`), its legs and weighted tokens kept
 *  on its row as they run — what the board row reads against the budget, never a second meter: a resume, a restart
 *  or a re-placement is the same task under the same caps. Unreadable or incomplete history refuses
 *  initialization; it must never start a fresh zero counter. */
export const taskWatch = (o: { readonly store: Store; readonly limits: () => Pick<Limits, 'legs'> }, taskId: string): Result<TaskWatch, Error> => {
  const task = o.store.task(taskId);
  if (!task.ok) return task;
  if (task.value === null) return err(new Error(`no task #${taskId}`));
  const legs = task.value.legs ?? 0;
  const before = spentBefore(o.store, taskId, legs);
  if (!before.ok) return before;
  return ok(createWatch(o.limits().legs, { ...before.value, kept: (n) => { o.store.updateTask(taskId, { legs: n.legs, tokensSpent: Math.round(n.weighted) }); } }));
};

/** Point at work already filed instead of asking for the same remainder to be planned again. */
const capNext = (store: Store, id: string): string => {
  const next = taskRows(store).filter((r) => carriesOn(r) === id);
  if (next.length === 0) return 'Split it instead: delegate what is left of it as smaller tasks that each start fresh';
  return `Its remaining work is already filed: ${next.map((r) => `#${r.id} (${r.state === 'queued' || r.state === 'paused' ? '/resume' : '/report'} ${r.id})`).join(', ')}`;
};

/** **A task at its caps is not resumed, it is split** (Dependable, part 15): what it spent over its whole life, read as
 *  its watch would start from it (`spentBefore`, the row's legs), against its caps (`watch.ts reached`) — as the words its
 *  row and a `/resume` say, else ''. Every resume asks it: a person's, a restart's, the queue's send-back, the front's
 *  recovery. Unreadable or incomplete history holds the resume until its evidence is restored. */
export const overBudget = (o: { readonly store: Store; readonly limits: () => Pick<Limits, 'legs'> }, row: Pick<TaskRow, 'id' | 'legs' | 'tokensSpent' | 'summary'>): string => {
  const before = spentBefore(o.store, row.id, row.legs ?? 0);
  if (!before.ok) return allowanceUnavailable(before.error);
  const spent = row.summary.startsWith(CAP_HANDOFF) ? CAP_HANDOFF : reached({ legs: row.legs ?? 0, weighted: before.value.weighted }, o.limits().legs);
  if (spent === '') return '';
  const reason = spent === CAP_HANDOFF ? spent : `over its budget — ${spent}`;
  return `${reason}: a resume would read its whole history again, so it is not resumed. ${capNext(o.store, row.id)}`;
};

/** **What a task cost, and whose the money was** (the 2026-09-22 drive, row 6).
 *
 *  Every screen that answered "what did this task cost" read it off the task's **last worker**: `$0.24` for a task
 *  whose tester had spent `$0.78` before the builder started — about 4× under, and under by exactly the amount a
 *  developer is deciding on. The store row was right all along (`tasks.cost_usd` held `1.0283`), so nothing here is
 *  a new number; it is the one number the ledger has always been able to give, with one owner (R7) instead of six
 *  readings of a worker node.
 *
 *  The task's own rows and nothing else: a review filed as its own task carries its own cost on its own row, and
 *  folding it in here would be the same number twice — once on the review's row and once on the reviewed task's.
 *  What *is* the task's is a review that ran as one call (`review-call.ts`), which has no row of its own; it is
 *  billed here, with `review` as its role. */
export const spentOnTask = (store: Store, taskId: string): { readonly costUsd: number; readonly shares: readonly Share[] } => {
  const rows = store.usage({ taskId });
  if (!rows.ok) return { costUsd: 0, shares: [] };
  const order: string[] = [];
  const by = new Map<string, number>();
  for (const r of rows.value) {
    const role = r.role === '' ? UNNAMED : r.role;
    if (!by.has(role)) order.push(role);
    by.set(role, (by.get(role) ?? 0) + r.costUsd);
  }
  return { costUsd: rows.value.reduce((n, r) => n + r.costUsd, 0), shares: order.map((role) => ({ role, costUsd: by.get(role) ?? 0 })) };
};

/** **What a reader asking "what did this task cost" is handed** (the drive's row 6): the task's own total and
 *  split, plus what each review filed on it cost on its **own** row. The reviews are named, never folded into the
 *  total — a review is a task with a row and a cost of its own, and folding it in would put the same money on two
 *  rows. Kept apart from `spentOnTask`, which the runner calls on every usage event and must stay one query.
 *
 *  **`reviewOf` alone is not "a review of it".** A *fix* filed from a verdict carries the same pointer — the fix is
 *  filed as `implement` against the row it fixes (`review.ts fixFor`) — so read against the drive's own store this
 *  named the fix task #8 as a review of #6. The mode is what tells them apart. */
export const taskCost = (store: Store, id: string): TaskCost => ({
  ...spentOnTask(store, id),
  reviews: taskRows(store).filter((r) => r.reviewOf === id && r.mode === 'review').map((r) => ({ taskId: r.id, costUsd: spentOnTask(store, r.id).costUsd })),
  usage: taskUsage(store, id),
});

/** A task's own usage off the ledger, or why it could not be summed: what `task.cost` carries to the report screen
 *  and what the chat's `/report N` says (S158) — one reading, so the two say the same totals. **A tab you drive is
 *  marked `driven`** (walk 6, 2026-11-29): its calls are your own CLI's (`workers/pool-room.ts`), on its plan or its key,
 *  and the ledger holds none of them, so its report said "no usage recorded" of a turn that plainly ran. */
export const taskUsage = (store: Store, id: string): UsageRead => {
  const usage = usageOf(store, { taskId: id });
  if (!usage.ok) return { failed: usage.error.message };
  const row = store.task(id);
  return row.ok && row.value !== null && row.value.room !== '' ? { ...usage.value, driven: true } : usage.value;
};

const USD_DECIMALS = 2;

/** **The accounting day's first millisecond**: the last 24 hours. One boundary for every reading of "today" — the
 *  dollars the gate holds, the token line, and the usage line `/status` says — so their totals reconcile. */
export const dayStart = (now: number): number => now - MS_PER_DAY;

/** The dollars this daemon spent in the last 24 hours, across every repo: the one reading of "today". The spawn
 *  gate (`overDay`) and the front's spend line both read it here, so the day a ceiling is held against and the
 *  day the chat says are the same day (2026-10-14: an all-time sum beside the day's ceiling read as the day's).
 *
 *  **Only money is in it** — every writer books a row's dollars as billed or as nothing: a plan's turn at `$0`
 *  however the CLI priced it (the stream worker's `paid`), a raw worker off a key only (`workers/raw.ts`), the
 *  chat by its candidate's billing (`providers/index.ts spentOn`). `on` narrows it to the workers of those adapters,
 *  by the row's worker identity: what a plan spawn could add to (S115), never a key's or the chat's. */
export const spentToday = (store: Store, now: number, on?: readonly string[]): number => {
  const rows = store.usage({ since: dayStart(now) });
  const mine = (r: UsageRow): boolean => on === undefined || (r.path === 'worker' && on.includes(adapterOfRow(r)));
  return rows.ok ? rows.value.filter(mine).reduce((n, r) => n + r.costUsd, 0) : 0;
};

/** The day's token line for work that can bill a key, under a day of `dayUsd`. It moves with the dollar line: a
 *  `spend up to $N a day` rule raises both, so the held words, and the line `/budget` says, stay true. It is held
 *  against the tokens that billed a key (`key-spend.ts billedAKey`), never a plan's: the rule that scales it lifts it. */
export const dayTokens = (dayUsd: number): number => Math.round((BUDGET.perDayTokens * dayUsd) / BUDGET.perDayUsd);

/** Everything this daemon has run today, against the two ceilings a day has: dollars where a vendor prices
 *  them, tokens where nothing does. '' while both hold.
 *
 *  **What each half bounds** (S115, the owner's day of 2026-10-15). The dollar half bounds money billed — a key, a
 *  metered endpoint, a plan's extra usage (`BUDGET.perDayUsd`, `core/budgets.ts`). The token half was written as
 *  the ceiling "where nothing is billed" (M17 E6), scaled by the dollar rule so a `spend up to $N a day` raised both.
 *  Read together over every row, that put a dollar rule on work that costs no dollars: with every role moved to a
 *  plan the key spent $1.00 in four hours, yet the day held each new worker — first on $182 of the key's spend
 *  from before the move, against $50, then at 18:20 on 32252k plan tokens against the 32000k a $200 rule scaled to
 *  — and the owner raised a spend rule to run free work.
 *
 *  So `plan`, the adapters a spawn on no key could land on, reads the day as that work's own: the dollars its own
 *  workers billed (a plan's extra usage — nothing, on a plan inside its window), and no token line. A plan's tokens
 *  are bounded by the plan's own window (`quota.ts`, the gate's `waitOutQuota`) and by Briefy's runaway guards: the
 *  legs, the task budget (`KILL.maxTaskTokens`), the leash, and its request's allowance (`request-room.ts`). Work that can bill a
 *  key meets its dollars exactly as before, over every row, and the token line over the rows that billed a key: an
 *  unpriced key model books `$0` (`providers/index.ts spentOn`), and the token line is the only one that ever reaches
 *  it. Summed over every row, a day of free plan tokens held the first task a role then pointed at a key put up (R20
 *  review of S115): the dollar rule's line, filled by work that cost no dollar.
 *
 *  **The day is the daemon's, deliberately across every repo.** `forRepo` does not scope `usage`, and here that
 *  is the right reading rather than the defect it is on `/cost` (§25.26 row 10): "everything this daemon runs in
 *  a day" is one number for the machine, and a ceiling that reset itself per repo would be six ceilings.
 *
 *  **One owner** (R7): the spawn gate asks this before every worker starts (`harness/gate.ts`), and that is
 *  every task there is — a goal's tasks are filed through the same runner, so they meet it too. The gate is the
 *  only caller, which is the point: two readings of what a day costs is how they come to disagree. Until now
 *  nothing asked it at all —
 *  `BUDGET.perDayUsd` appeared nowhere outside its own definition (§25.26 row 10). */
export const dayAllowance = (store: Store, dayUsd: number, now: number, plan?: readonly string[]): Result<string, Error> => {
  const rows = allowanceRows(store, { since: dayStart(now) });
  if (!rows.ok) return rows;
  const mine = plan === undefined ? rows.value : rows.value.filter((r) => r.path === 'worker' && plan.includes(adapterOfRow(r)));
  // A call on a key that never said all it spent is held in the day it began, tokens and dollars (`callsToday`).
  const held = attempt(() => (plan === undefined ? callsToday(store, now) : { tokens: 0, usd: 0 }));
  if (!held.ok) return held;
  const usd = mine.reduce((sum, row) => sum + row.costUsd, held.value.usd);
  const lost = held.value.usd === 0 ? '' : `, $${held.value.usd.toFixed(USD_DECIMALS)} of it held for calls that never said what they spent`;
  if (usd > dayUsd) return ok(`$${usd.toFixed(USD_DECIMALS)} spent today${lost}, of a $${String(dayUsd)} daily ceiling`);
  if (plan !== undefined) return ok('');
  const tokens = rows.value.filter(billedAKey).reduce((sum, row) => sum + spentOf(row, cachedInputRatio(null)).weighted, held.value.tokens), ceiling = dayTokens(dayUsd);
  return ok(tokens > ceiling ? `${thousands(tokens)} tokens on a key today, of a ${thousands(ceiling)} daily ceiling` : '');
};

export { reserveDayTokens, settleReservation, reconcileReservations, type SpendDispatch } from './spend-reservations.js';

/** **The owner's dated baseline** for the comparisons `/status` says (g22): `{ date, period, samples }`, checked by
 *  `spend-usage.ts baselineWire` where it is read. None is recorded in this repo yet, so every baseline sample says
 *  it is unavailable; numbers go here only as the owner measured and dated them, never as a guess. */
export const OWNER_BASELINE: unknown = null;

/** The most rotations one period's reading asks the event log for: far past any day this daemon has run. */
const ROTATIONS_READ = 10_000;
const FINISHED: ReadonlySet<string> = new Set(['done', 'merged']);
const SMALL: ReadonlySet<string> = new Set(['trivial', 'small']);

/** The tokens these tasks spent since `since` — the reading the task budget holds (`spentTokens`), on the period's
 *  rows only: a task's whole ledger put last week's spend in a sample said to be the last 24 h (review of #448). */
const perTask = (store: Store, ids: readonly string[], since: number, none: string): Sample => (ids.length === 0 ? { unavailable: none } : { total: ids.reduce((n, taskId) => n + spentTokens(store, { taskId, since }), 0), of: ids.length });

const UNRELATED_RED: Sample = { unavailable: 'no record counts an unrelated-red round — the throw-probe says its ruling, and books none' };

/** Every sample, where the store could not be read: the error said on each, never a zero standing in for it. */
const unread = (e: Error): Readonly<Record<SampleKey, Sample>> => {
  const lost: Sample = { unavailable: `the store could not be read — ${e.message}` };
  return { mergedChange: lost, smallFix: lost, handover: lost, codexCache: lost, unrelatedRed: UNRELATED_RED };
};

/** **What was measured since `since`, sample by sample** — off the ledger, the board and the event log, and only
 *  what one of them records. A sample nothing records is unavailable, with why: an unrelated red is a ruling the
 *  throw-probe says (`recourse.ts`), never a row any reader can count, so that sample is never a number here.
 *  **Every sample is the period's**: a task counts where it spent in it, and only what it spent in it — never a task
 *  some update touched in the period, carrying a ledger from before it (review of #448). */
export const measuredSamples = (store: Store, since: number): Readonly<Record<SampleKey, Sample>> => {
  const rows = store.usage({ since });
  const tasks = store.tasks();
  if (!rows.ok) return unread(rows.error);
  if (!tasks.ok) return unread(tasks.error);
  const issues = accountingIssues(store, { since });
  if (!issues.ok || issues.value.length > 0 || rows.value.some((r) => r.cacheKnown === false)) return unread(new Error('native accounting is incomplete; usage comparisons are unavailable'));
  const spent = new Set(rows.value.flatMap((r) => (r.taskId === null ? [] : [r.taskId])));
  const recent = tasks.value.filter((t) => spent.has(t.id));
  const merged = recent.filter((t) => t.state === 'merged').map((t) => t.id);
  const small = recent.filter((t) => FINISHED.has(t.state) && t.mode === 'implement' && SMALL.has(parseSpec(t.brief)?.size ?? '')).map((t) => t.id);
  const busy = spent.size;
  const rotated = store.recent(['worker.rotated'], ROTATIONS_READ, undefined, { at: since });
  const handover: Sample = !rotated.ok ? { unavailable: `the event log could not be read — ${rotated.error.message}` } : busy === 0 ? { unavailable: 'no task used anything' } : { total: rotated.value.length, of: busy };
  const codex = rows.value.filter((r) => r.path === 'worker' && adapterOfRow(r) === 'codex');
  const side = codex.reduce((n, r) => n + inputSide(r), 0);
  return {
    mergedChange: perTask(store, merged, since, 'no merged change spent in the period'),
    smallFix: perTask(store, small, since, 'no finished small fix spent in the period'),
    handover,
    codexCache: side === 0 ? { unavailable: 'no Codex turn read anything' } : { total: codex.reduce((n, r) => n + r.cacheRead, 0), of: side },
    unrelatedRed: UNRELATED_RED,
  };
};
