// The estimate contract (§12 phase 3). A meter shows money leaving; an orchestrator says what a goal will cost
// before it starts and tells you when it was wrong. Every number here is computed from rows Briefy already
// writes — the median duration and spend of the finished tasks in this repo, per adapter and per mode — so an
// estimate is a measurement of this repo's own history and never a guess dressed as one.
//
// Two things fall out of the same table: a defensible default for the budget ceiling, and the outcome record
// that lets assignment learn which model is good at which work here. The estimates improve with use, which is
// the only thing in the product that compounds.
import { stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { tryCatch, type Result } from '../core/result.js';
import type { Plan } from '../core/goal.js';
import { ESTIMATE, KILL } from '../core/budgets.js';
import { ownCallsOr, type Config } from '../core/config.js';
import { parseBriefLine, piecesOf, type Mode } from '../core/intent.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import { arbiterOn, type Arbiter, type Size, type Sized as TaskSize } from './arbiter.js';
import { ceilingFor, pathsIn } from './shape.js';
import { splitSpec } from './spec.js';
import { percentile } from '../core/stats.js';
import { legsOver, overItsCap } from './watch.js';

const MS_PER_MINUTE = 60_000;
const { enoughSamples: ENOUGH, unknownTaskMs: UNKNOWN_MS } = ESTIMATE;
const HALF = 2;

export type Outcome = { readonly ms: number; readonly costUsd: number; readonly tokens: number };
export type Estimate = { readonly ms: number; readonly costUsd: number; readonly tokens: number; readonly from: number };

const median = (ns: readonly number[]): number => {
  if (ns.length === 0) return 0;
  const sorted = [...ns].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / HALF);
  return sorted.length % HALF === 0 ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / HALF : (sorted[mid] ?? 0);
};

/** A task that actually finished: anything else says nothing about how long the work takes. */
const finished = (rows: readonly TaskRow[]): readonly TaskRow[] => rows.filter((r) => (r.state === 'done' || r.state === 'merged') && r.updatedAt > r.at);

const outcomeOf = (rows: readonly TaskRow[]): Outcome => ({
  ms: median(rows.map((r) => r.updatedAt - r.at)),
  costUsd: median(rows.map((r) => r.costUsd)),
  tokens: median(rows.map((r) => r.contextTokens)),
});

/** What one task of this shape has cost here before: its own kind if there is enough of it, else the repo's. */
export const outcomeFor = (rows: readonly TaskRow[], { mode, adapter }: { readonly mode: string; readonly adapter: string | null }): Outcome => {
  const done = finished(rows);
  const alike = done.filter((r) => r.mode === mode && (adapter === null || r.adapter === adapter));
  const sample = alike.length >= ENOUGH ? alike : done;
  return sample.length === 0 ? { ms: UNKNOWN_MS, costUsd: 0, tokens: 0 } : outcomeOf(sample);
};

/** The critical path: tasks with no dependencies run together, so a plan takes as long as its longest chain,
 *  not as long as the sum of its parts. Cost is the sum either way — parallelism buys time, not money. */
const longestChain = (plan: Plan, msOf: (index: number) => number): number => {
  const depth = plan.tasks.map(() => 0);
  plan.tasks.forEach((t, i) => {
    const waits = t.depends_on.filter((d) => d >= 0 && d < i).map((d) => depth[d] ?? 0);
    depth[i] = Math.max(0, ...waits) + msOf(i);
  });
  return Math.max(0, ...depth);
};

/** A plan's estimate from the tasks this store has finished — the repo's own history (the store holds every repo's: the
 *  card says "in this repo"), never a goal's own tasks. The one estimate a plan has: the plan's card and its dialog
 *  read it alike (the first-time walk, 2026-11-28: "~2 min · 2%" on one, "~1 min · ~10%" on the other, two row sets). */
export const estimateFromStore = (store: { readonly tasks: () => Result<readonly TaskRow[], Error> }, plan: Plan, repo?: string | null): Estimate => {
  const done = store.tasks();
  return estimatePlan(plan, done.ok ? done.value.filter((t) => t.goalId === null && (repo === undefined || t.repo === repo)) : []);
};

export const estimatePlan = (plan: Plan, rows: readonly TaskRow[]): Estimate => {
  const each = plan.tasks.map((t) => outcomeFor(rows, { mode: t.mode, adapter: t.adapter ?? null }));
  return {
    ms: longestChain(plan, (i) => each[i]?.ms ?? UNKNOWN_MS),
    costUsd: each.reduce((n, o) => n + o.costUsd, 0),
    tokens: each.reduce((n, o) => n + o.tokens, 0),
    from: finished(rows).length,
  };
};

/** What the plan card says: one reading for the card and the plan dialog (`core/goal.ts estimateParts`). */
export { estimateLine } from '../core/goal.js';

/** **A brief sized to the leg cap before it starts** (the owner, 2026-10-15): #250 put three changes in one brief, #316
 *  and #321 were one UI slice each, and all three ran 13 legs against the 12-leg cap and needed a person to resume them.
 *  Read by `sizeOf` below and the planner's budget. A brief fits one task while its estimate is at most
 *  `fitTake`/`fitOf` of the leg cap it runs under — two thirds, a share of that cap and never a cap of its own. The two
 *  rates are what is assumed only where this repo has no cap stop on a file the brief names: `legsPerChange`, #250's
 *  three changes ran 13 legs, past the cap — over four a change; `legsPerFile`, #250 had twelve files changed at its
 *  thirteenth leg. */
export const SIZE = { fitTake: 2, fitOf: 3, legsPerChange: 4, legsPerFile: 1 } as const;

/** The most legs one task may be planned to take: two thirds of the cap it runs under (`SIZE`), so a brief that fits
 *  still has room for the legs nobody planned before the cap's warning, two legs short of it, ever reads. */
export const fitMark = (cap: number): number => Math.floor((cap * SIZE.fitTake) / SIZE.fitOf);

/** A call site as a brief names one: `src/core/budgets.ts:280` — a run read from its first character (`shape.ts`
 *  PATH, row 41), kept where what is before its line number is a file. */
const SITE = /(?<![\w@./-])[\w@./-]+:\d+/gu;
const FILE_AT = /\.[a-z]{1,6}:/iu;
/** The files a size line names before it says how many more. */
const NAMED = 3;

export type Sized = { readonly legs: number; readonly mark: number; readonly cap: number; readonly over: boolean; readonly line: string };
type SizeRow = Pick<TaskRow, 'id' | 'brief' | 'summary'> & Partial<Pick<TaskRow, 'legs' | 'tokensSpent' | 'state'>>;

/** A path as a sentence ends it: `src/a.ts.` is `src/a.ts`, named once. */
const ENDED = /\.$/u;
const filesIn = (text: string): readonly string[] => [...new Set(pathsIn(text).map((p) => p.replace(ENDED, '')))];
/** What a brief asks to change: its task and its done-when, never its typed constraints — a how-you-work rule ("then run
 *  only src/a.test.ts", the worker rule `goal.ts` writes) names a file the work must not be charged for. */
const askedIn = (text: string): string => {
  const brief = parseBriefLine(text);
  return [brief.task, ...brief.doneWhen].join('\n');
};

/** Whether `path` is a file in `repo`, or a new one in a folder it has (`src/new.ts`): never a folder, a path that
 *  climbs out of it, or a name with nowhere in it to go (`fix/goals-left-awaiting`, `14/44`, `paths.home`). */
const fileOf = async (repo: string, path: string): Promise<boolean> => {
  const at = join(repo, path);
  if (relative(repo, at).startsWith('..')) return false;
  const here = await tryCatch(() => stat(at));
  if (here.ok) return here.value.isFile();
  if (!path.includes('/')) return false;
  const folder = await tryCatch(() => stat(dirname(at)));
  return folder.ok && folder.value.isDirectory();
};

/** **The paths a brief names that are this repo's files** (2026-10-27): the sizer charged every path a brief cited —
 *  a branch, a URL, a ratio, the owner's pictures outside the repo — so #2060 was "~35 of 12 legs, 35 files" and
 *  one-change fixes were planned as goals (g161–g167). Read off the disk once per sizing, never on the loop's own
 *  clock (`daemon-loop.test.ts`), and handed to `sizeOf` as `inRepo`. */
export const repoFilesIn = async (repo: string, text: string): Promise<ReadonlySet<string>> => {
  const named = filesIn(text);
  // A repo that cannot be read says nothing of any path in it: each counts, as before there was a filter.
  const there = await tryCatch(() => stat(repo));
  if (!there.ok || !there.value.isDirectory()) return new Set(named);
  const kept = await Promise.all(named.map((path) => fileOf(repo, path)));
  return new Set(named.filter((_, i) => kept[i] === true));
};
const counted = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? '' : 's'}`;
const named = (files: readonly string[]): string => (files.length === 0 ? '' : ` (${files.slice(0, NAMED).join(', ')}${files.length > NAMED ? `, +${String(files.length - NAMED)} more` : ''})`);

/** The legs a stop ran: the leg cap's own count off what it wrote (`watch.ts legsOver`), else — stopped by the task
 *  budget or handed on near either cap (`overItsCap`) — the legs its row kept. The token budget stops tasks before the
 *  leg cap now: four of the five stops of 2026-11-01..03 (#3162, #3204, #3294, #3387) were at 8 to 12 legs. */
const ranOf = (r: SizeRow): number | null => legsOver(r.summary)?.ran ?? (overItsCap(r.summary) && (r.legs ?? 0) > 0 ? (r.legs ?? 0) : null);

/** This repo's tasks one of its caps stopped on a file the brief names too (`ranOf`); a stop later resumed to its end
 *  wrote over its summary, and is not counted. */
const stopsOn = (files: readonly string[], rows: readonly SizeRow[]): readonly { readonly id: string; readonly perChange: number }[] =>
  rows.flatMap((r) => {
    const ran = ranOf(r);
    const task = parseBriefLine(splitSpec(r.brief).line).task;
    return ran === null || !filesIn(task).some((f) => files.includes(f)) ? [] : [{ id: r.id, perChange: ran / Math.max(1, piecesOf(task)) }];
  });

/** **The task budget read in legs** (2026-11-03, the store over the 7 days before it): 139 finished implement tasks
 *  spent a median 112,090 weighted tokens a leg and 210,735 at the 90th percentile; the four killed at the 3M budget
 *  spent 250,369 to 386,386. A leg costs what this repo's finished tasks spent a leg at that percentile, and the budget
 *  affords that many legs: a brief is sized against the smaller of the leg cap and those. */
const RATE_AT = 0.9;
const budgetCap = (rows: readonly SizeRow[], cap: number): { readonly cap: number; readonly said: string } => {
  const rates = rows.filter((r) => (r.state === 'done' || r.state === 'merged') && (r.legs ?? 0) > 0 && (r.tokensSpent ?? 0) > 0).map((r) => (r.tokensSpent ?? 0) / (r.legs ?? 1)).sort((a, b) => a - b);
  if (rates.length < ENOUGH) return { cap, said: '' };
  const rate = Math.round(percentile(rates, RATE_AT));
  const legs = Math.floor(KILL.maxTaskTokens / Math.max(1, rate));
  return legs >= cap ? { cap, said: '' } : { cap: legs, said: `; the ${String(KILL.maxTaskTokens)}-token task budget affords ${counted(legs, 'leg')} at ${String(rate)} weighted tokens a leg, the 90th percentile of ${String(rates.length)} finished tasks here` };
};

/** Why a brief past the mark still runs as one task, or `''` where it is planned smaller: work that edits no file is
 *  not split by its size (only `implement` writes — `modes.ts`), and one change in one file is the smallest task there
 *  is — what keeps it inside the cap then is the watch's warning two legs short of it and the S110 commit. */
const whole = (mode: Mode, changes: number, files: number): string =>
  mode !== 'implement' ? `${mode} work edits no file, so it is not split by size` : changes === 1 && files <= 1 ? 'one change in one file is the smallest task there is' : '';

/** **A brief sized to the leg cap before it starts** (the owner, 2026-10-15: #250, #316 and #321 each ran 13 legs
 *  against the 12-leg cap). The evidence is the brief's own — its separate changes, the files and call sites it names
 *  (charged only where its mode edits them) — and this repo's tasks the cap stopped on those files. Where none was, the
 *  rate is `SIZE`'s and the line says it is assumed: an estimate is never a measurement it was not. `over`: past two
 *  thirds of the cap and splittable (`whole`), so it is planned as ordered smaller tasks rather than started as one. */
export const sizeOf = (text: string, o: { readonly cap: number; readonly rows: readonly SizeRow[]; readonly mode?: Mode; /** The repo's own files among those the brief names (`repoFilesIn`); absent, every path counts. */ readonly inRepo?: ReadonlySet<string> }): Sized => {
  const mode = o.mode ?? 'implement';
  const asked = askedIn(text);
  const files = filesIn(asked).filter((f) => o.inRepo?.has(f) ?? true);
  const sites = new Set([...asked.matchAll(SITE)].map((m) => m[0]).filter((m) => FILE_AT.test(m) && files.includes(m.slice(0, m.lastIndexOf(':'))))).size;
  const changes = Math.max(1, piecesOf(text));
  const stops = stopsOn(files, o.rows);
  const perChange = stops.length === 0 ? SIZE.legsPerChange : Math.ceil(median(stops.map((s) => s.perChange)));
  const legs = Math.max(changes * perChange, mode === 'implement' ? Math.max(files.length, sites) * SIZE.legsPerFile : 0);
  const budget = budgetCap(o.rows, o.cap);
  const mark = fitMark(budget.cap);
  const kept = legs > mark ? whole(mode, changes, files.length) : '';
  const over = legs > mark && kept === '';
  const rate =
    stops.length === 0
      ? `no task here stopped at its cap on a file it names — ${String(perChange)} legs a change assumed`
      : `${stops.map((s) => `#${s.id}`).join(', ')} stopped at its cap on a file it names — at least ${String(perChange)} legs a change measured`;
  const evidence = `${counted(changes, 'change')}, ${counted(files.length, 'file')}${named(files)}, ${counted(sites, 'call site')}; ${rate}${budget.said}`;
  const verdict = legs <= mark ? 'inside' : 'past';
  const fits = over ? '' : `${kept === '' ? '' : `, but ${kept}`}, so one task fits`;
  const line = `~${String(legs)} of ${String(budget.cap)} legs, ${verdict} the ${String(mark)}-leg two-thirds mark${fits}: ${evidence}`;
  return { legs, mark, cap: budget.cap, over, line };
};

/** `sizeOf` against this repo's own rows: the door that files it, the planner and the spec writer read the same. */
export const sizedIn = (store: Pick<Store, 'tasks'>, repo: string, text: string, o: { readonly cap: number; readonly mode?: Mode; readonly inRepo?: ReadonlySet<string> }): Sized => sizeOf(text, { ...o, rows: taskRows(store).filter((r) => r.repo === repo) });

/** A brief this long carries enough to build and prove to be `large` (step 3b, the owner's store 2026-10-25: over
 *  616 compiled tasks, big = the top third by the tokens each really spent, 350+ words caught 120 big tasks with 112
 *  wrongly large against the size call's 127 and 116 — about the call, where the leg estimate called its large tasks
 *  cheaper than its small ones). */
const LARGE_BRIEF_WORDS = 350;

/** The task word with own calls in workers, never a second estimate. Only the existing object ceiling can waive
 *  tests (`trivial`); other code is large when its brief is long and small otherwise. Splitting is `sizeOf`'s `over`,
 *  not this: a one-file task can be large and still whole. Non-implement work keeps today's unsized `large` word. */
const wordsOf = (text: string): number => text.match(/\S+/gu)?.length ?? 0;
export const taskSize = (text: string, mode: Mode): Size =>
  mode !== 'implement' ? 'large' : ceilingFor(text) ?? (wordsOf(text) >= LARGE_BRIEF_WORDS ? 'large' : 'small');

/** Why `taskSize` said what it said, in the words the Size line carries after its word (`spec.ts`: `Size: <word> — <why>`). */
export const sizeReasonOf = (text: string, mode: Mode): string => {
  if (mode !== 'implement') return `${mode} work stays whole`;
  const ceiling = ceilingFor(text);
  return ceiling === null ? `${String(wordsOf(text))} words in the brief; a longer brief carries more to build and prove` : `the existing ${ceiling} object ceiling`;
};

export type SizingContext = {
  readonly config?: (() => Pick<Config, 'ownCalls'>) | undefined;
  readonly store: Pick<Store, 'tasks'>;
  readonly repo: string;
  readonly judge?: Arbiter;
  readonly legs?: () => number;
};

/** One history reader and one estimate for size and Legs. The disabled call keeps its inputs and budget; its
 *  leg evidence is still read only after expansion. Enabled sizing reuses its estimate across that await. */
export const sizeFor = (d: SizingContext, ask: Parameters<Arbiter['size']>[0], mode: Mode, inRepo?: ReadonlySet<string>): { readonly size: TaskSize | Promise<TaskSize>; readonly legs: () => Sized } => {
  const legs = (): Sized => sizedIn(d.store, d.repo, ask.line, { cap: d.legs?.() ?? KILL.maxLegs, mode, ...(inRepo === undefined ? {} : { inRepo }) });
  if (!ownCallsOr(d.config, d.repo)) return { size: (d.judge ?? arbiterOn()).size(ask), legs };
  const estimated = legs();
  return { size: { size: taskSize(ask.line, mode), nothing: '', sizeReason: sizeReasonOf(ask.line, mode) }, legs: () => estimated };
};

const USD_DECIMALS = 2;

/** What a review will cost, from the reviews this store has already run — said on the row before a token is spent
 *  (M11.5). A second full worker pass at ~0.65× the task was on by default and silent about it. */
export const reviewPriced = (rows: readonly TaskRow[]): { readonly ms: number; readonly costUsd: number; readonly tokens: number; readonly line: string } => {
  const e = outcomeFor(rows, { mode: 'review', adapter: null });
  const line = e.ms === 0 ? 'cost: no review on record yet to estimate from' : `cost: ~${String(Math.round(e.ms / MS_PER_MINUTE))} min${e.costUsd > 0 ? ` · ~$${e.costUsd.toFixed(USD_DECIMALS)}` : ''} · ~${String(Math.round(e.tokens))} tokens, from earlier reviews`;
  return { ...e, line };
};
