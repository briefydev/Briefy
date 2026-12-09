// E162's one account of a task run: **what happened to it and how it was run**, kept in its result row under
// `happened` so a run can be judged from its own file. Until 2026-11-16 a row said `oracle=FAIL` and no more, a "done"
// wired in nowhere passed unseen, and what Briefy's runner did to a task (its requests, its verifier's refusals,
// corrections and warnings, its review) was only in the store: the owner read SQLite by hand to judge a run. Every one
// of those facts is read here, one way, for every arm: the hidden check's own words (`hidden-check.ts`), the diff
// (`unwired.ts`), and the task's own store rows. What was not read is null, never 0 or an empty list.
import { z } from 'zod';
import type { Stamped } from '../../core/events.js';
import type { Result } from '../../core/result.js';
import type { Store, UsageRow } from '../../memory/store.js';
import { finalReview, hiddenFailure, routeUnavailable, sessionCorrections } from './outcomes.js';
import { shortForm } from './hidden-check.js';
import type { Runtime } from './runtime.js';
import { unwiredExports } from './unwired.js';
import { countTokens, rowCacheSide, rowRole } from './usage-tokens.js';

const count = z.number().int().nonnegative();
const byName = z.record(z.string(), z.number());
/** Usage rows booked to the task: `rows` of them, each a request or a leg that ended. `agent` had cache reads — an agent
 *  leg, whose every turn reads its transcript back; `plain` had none — a request that used no tools. A row whose vendor
 *  sent no cache count is in `rows` alone. */
const legs = z.object({ rows: count, agent: count, plain: count });
/** The task's verifier, off its `task.verified` and `task.correction` rows: how many reports it refused and the first
 *  failing check of the first refusal, the times the work was sent back by cause (`verification` is the verifier's),
 *  and the checks that only warned on its **last** verification — a done with a warning is not a clean done. */
const verifier = z.object({ refusals: count, firstRefusal: z.string().nullable(), corrections: byName, warnings: z.array(z.object({ check: z.string(), evidence: z.string() })).readonly() });
/** With the review dial on (the default; BENCH_REVIEW=off turns it off): verdicts given, what stood in the way at the
 *  first and at the last (`task.reviewed` blocking), fix tasks filed, whether the task and every fix ended done, each
 *  role's tokens booked after the task first reported done, and the seconds from that done to the review's and its
 *  fixes' last move — what the review and its fixes cost, apart from the work before them. `settled` false: the arm's
 *  time ran out with a review still being made, and the work was judged where it stood. */
const review = z.object({ state: z.enum(['accepted', 'refused', 'pending']).nullable().default(null), sameSessionCorrections: count.nullable().default(null), rounds: count, mustFix: count.nullable(), open: count.nullable(), fixes: count, endedDone: z.boolean(), afterDone: byName.nullable(), seconds: z.number(), settled: z.boolean() });
/** On the last run measured before BENCH_MAX_TOKENS stopped the run (`budget.ts`). */
const stopped = z.object({ limit: z.number(), booked: z.number(), notStarted: count });

export const happenedSchema = z.object({
  /** How the row's `effort` is known: `pinned` (the bench passed it to the CLI), `banner` (the CLI printed it),
   *  `config` (read from the CLI's own config file, never written), `setting` (Briefy's /effort); null where nothing said. */
  effortFrom: z.string().nullable(),
  /** Where the arm's own checks ran: `jail <backend>` for Briefy, whose gate runs a task's checks jailed
   *  (`harness/merge-after.ts runnerIn`), `host` for a tool that runs its own. Until 2026-11-16 no row said it, and a
   *  jailed arm was compared with unjailed ones: an old snapshot's suite is red inside the jail before a worker
   *  touches it (tests that expect the host), so the jailed arm alone paid for refusals the others never met. */
  checksIn: z.string().nullable(),
  /** The review dial the arm ran with: `on` or `off` for Briefy's doors, `none` for a tool with no review step; null
   *  where nothing was read. Two arms that differ here did not run the same acceptance checks. */
  reviewDial: z.enum(['on', 'off', 'none']).nullable().default(null),
  /** Why the hidden check did not pass: the first 2,000 characters of what it printed from where its failure starts,
   *  or why it never ran. null where it passed, and where a failing check left nothing to keep. */
  hiddenCheck: z.string().nullable(),
  hiddenResult: z.enum(['pass', 'fail', 'unavailable']).nullable().default(null),
  routeUnavailable: z.boolean().nullable().default(null),
  /** Exported values in files the change created that no other non-test file refers to (`unwired.ts`): [] is none. */
  unwired: z.array(z.string()).readonly().nullable(),
  /** What Briefy's runner did; null for a rival and through the chat. Each part null where its rows could not be read. */
  runner: z.object({ legs: legs.nullable(), verifier: verifier.nullable(), review: review.nullable() }).nullable(),
  stopped: stopped.nullable(),
});
export type Happened = z.infer<typeof happenedSchema>;
type Runner = NonNullable<Happened['runner']>;
/** A run nothing was read of (the ladder's watched main, L5): every part unknown. */
export const NOTHING_READ: Happened = { effortFrom: null, checksIn: null, reviewDial: null, hiddenCheck: null, hiddenResult: null, routeUnavailable: null, unwired: null, runner: null, stopped: null };

/** What the runner arm hands over of one task: its store rows as they are, read nowhere else. */
export type TaskRows = {
  readonly taskId: string;
  /** Every usage row the run booked, or null where the ledger could not be read whole. */
  readonly usage: readonly UsageRow[] | null;
  /** The run's task events off the store (`storyDuring`), or null where they could not be read. */
  readonly events: readonly Stamped[] | null;
  /** With the review dial on: when the task first reported done, how it ended, how each fix filed against it did, and
   *  the wait for them (`arm-briefy.ts reviewWait`). */
  readonly review: { readonly final?: { readonly state: string; readonly blocking: number } | undefined; readonly doneAt: number; readonly ended: string; readonly fixes: readonly string[]; readonly seconds: number; readonly settled: boolean } | null;
};

const STORY: readonly string[] = ['task.correction', 'task.verified', 'task.reviewed', 'task.told', 'task.resumed'];
const STORY_READ = 10_000;
/** The run's task events as the store holds them from here on. Read off the store and not the bus: a correction is
 *  written to the store alone (`harness/request-diagnostics.ts`), so the bus never saw one. */
export const storyDuring = (store: Pick<Store, 'lastSeq' | 'recent'>): (() => readonly Stamped[] | null) => {
  const before = store.lastSeq();
  return () => {
    const read = store.recent(STORY, STORY_READ, undefined, { seq: before + 1 });
    // A read that fills its limit may have left events out: unknown, never a short count.
    return read.ok && read.value.length < STORY_READ ? read.value : null;
  };
};

/** **How often the work was sent back.** A refused verification is not one: on 2026-11-15 three single-leg tasks read
 *  one correction each, where the verifier had refused a test that was red on the base too and the supervisor accepted
 *  the report over it — no second leg ran. The store's `task.correction` rows are the legs that were granted. */
export const correctionCount = (events: readonly Stamped[] | null): number | null =>
  events === null ? null : events.filter((e) => e.type === 'task.correction').length + (sessionCorrections(events) ?? 0);

const tally = (names: readonly string[]): Readonly<Record<string, number>> =>
  Object.fromEntries([...Map.groupBy(names, (name) => name)].map(([name, all]) => [name, all.length]));

const EVIDENCE_CHARS = 200;
const firstLine = (text: string): string => (text.split('\n').find((line) => line.trim() !== '') ?? '').trim().slice(0, EVIDENCE_CHARS);

const verifierOf = (own: readonly Stamped[]): NonNullable<Runner['verifier']> => {
  const verdicts = own.flatMap((e) => (e.type === 'task.verified' ? [e] : []));
  const refused = verdicts.filter((v) => !v.passed);
  const last = verdicts.at(-1)?.checks ?? [];
  return {
    refusals: refused.length,
    firstRefusal: refused[0]?.checks.find((c) => !c.ok)?.name ?? null,
    corrections: tally(own.flatMap((e) => (e.type === 'task.correction' ? [e.cause] : []))),
    warnings: last.filter((c) => c.warning === true).map((c) => ({ check: c.name, evidence: firstLine(c.evidence) })),
  };
};

const legsOf = (rows: readonly UsageRow[]): NonNullable<Runner['legs']> =>
  ({ rows: rows.length, agent: rows.filter((r) => r.cacheRead > 0).length, plain: rows.filter((r) => r.cacheRead === 0 && r.cacheKnown !== false).length });

const DONE: ReadonlySet<string> = new Set(['done', 'merged']);
const tokensBy = (rows: readonly UsageRow[]): Readonly<Record<string, number>> =>
  Object.fromEntries([...Map.groupBy(rows, rowRole)].map(([role, mine]) => [role, mine.reduce((n, u) => n + countTokens(u, rowCacheSide(u)).tokens, 0)]));

/** Every verdict of the run is this task's: the runner door hands over one line, and a fix's re-check is its review too. */
const reviewOf = (t: TaskRows, at: NonNullable<TaskRows['review']>, events: readonly Stamped[]): NonNullable<Runner['review']> => {
  const verdicts = events.flatMap((e) => (e.type === 'task.reviewed' ? [e] : []));
  return {
    state: at.settled ? finalReview(at.final) : 'pending',
    sameSessionCorrections: sessionCorrections(events, t.taskId),
    rounds: verdicts.length,
    mustFix: verdicts[0]?.blocking ?? null,
    open: verdicts.at(-1)?.blocking ?? null,
    fixes: at.fixes.length,
    endedDone: [at.ended, ...at.fixes].every((state) => DONE.has(state)),
    afterDone: t.usage === null ? null : tokensBy(t.usage.filter((u) => u.at > at.doneAt)),
    seconds: at.seconds,
    settled: at.settled,
  };
};

const runnerOf = (t: TaskRows): Runner => ({
  legs: t.usage === null ? null : legsOf(t.usage.filter((u) => u.taskId === t.taskId)),
  verifier: t.events === null ? null : verifierOf(t.events.filter((e) => 'taskId' in e && e.taskId === t.taskId)),
  review: t.review === null || t.events === null ? null : reviewOf(t, t.review, t.events),
});

/** **The CLI version Briefy's workers ran**, off the runtimes the run observed (`runtime.ts`): on 2026-11-15 the worker
 *  ran runtime 0.163.0 beside a plain arm on 0.160.0 and the Briefy rows said no version at all. Several, where workers
 *  ran several; null where any worker's was not observed — a guess would read as a match. */
export const versionRan = (runtimes: readonly Runtime[] | null | undefined): string | null => {
  const seen = runtimes ?? [];
  if (seen.length === 0 || seen.some((r) => r.runtimes === null)) return null;
  return [...new Set(seen.flatMap((r) => (r.runtimes ?? []).map((x) => x.version)))].sort().join(', ');
};

/** Where a tool's own checks run on this machine (`happened.checksIn`): Briefy's in the jail the machine gives it —
 *  on the host where it gives none — and every other tool's on the host. null where the jail could not be read. */
export const checksPlace = (tool: string, backend: Result<string, string>): string | null => {
  if (tool !== 'briefy') return 'host';
  if (!backend.ok) return null;
  return backend.value === 'off' ? 'host' : `jail ${backend.value}`;
};

type Runs = readonly { readonly metrics: { readonly happened: Happened | null } }[];
const wordsIn = (runs: Runs, of: (h: Happened) => string | null): string =>
  [...new Set(runs.map((s) => (s.metrics.happened === null ? null : of(s.metrics.happened)) ?? 'not reported'))].sort().join(', ') || 'not reported';

/** An arm's runs, said in one line: where its checks ran, and its review dial. Two arms that differ here did not do the
 *  same work, so both are printed for every arm, in the run's footer and in every comparison (`compare.ts`). */
export const armLine = (arm: string, runs: Runs): string =>
  `${arm}: its own checks ran in ${wordsIn(runs, (h) => h.checksIn)} · review ${wordsIn(runs, (h) => h.reviewDial)}`;

type Ran = {
  /** The fixture, the revision the work started from, and the branch that holds it. */
  readonly repo: string; readonly base: string | null; readonly branch: string | null;
  /** The hidden check's verdict and what it said where it failed (`hidden-check.ts hearing`). */
  readonly passed: boolean; readonly said: string | null; readonly hiddenResult?: 'pass' | 'fail' | 'unavailable';
  readonly checksIn: string | null;
  /** What the arm said of its run (`arms.ts Outcome`): how its effort is known, its review dial, and the runner door's
   *  store rows. */
  readonly outcome: { readonly error?: string; readonly effortFrom?: string | undefined; readonly review?: 'on' | 'off' | undefined; readonly taskRows?: TaskRows | undefined };
};

/** The one place a run's account is put together, for every arm. */
export const whatHappened = async (o: Ran): Promise<Happened> => ({
  effortFrom: o.outcome.effortFrom ?? null,
  checksIn: o.checksIn,
  reviewDial: o.outcome.review ?? 'none',
  hiddenCheck: o.passed ? null : o.said,
  hiddenResult: o.hiddenResult ?? (o.passed ? 'pass' : hiddenFailure(o.said)),
  routeUnavailable: routeUnavailable(o.outcome.error),
  unwired: o.base === null ? null : await unwiredExports(o.repo, o.base, o.branch),
  runner: o.outcome.taskRows === undefined ? null : runnerOf(o.outcome.taskRows),
  stopped: null,
});

const THOUSAND = 1000;
const total = (by: Readonly<Record<string, number>>): number => Object.values(by).reduce((n, x) => n + x, 0);
const named = (by: Readonly<Record<string, number>>, said: (n: number) => string = String): string =>
  Object.entries(by).sort(([a], [b]) => a.localeCompare(b)).map(([name, n]) => `${name} ${said(n)}`).join(', ');
const whole = (n: number): string => n.toLocaleString('en-US');

const legsWords = (l: Runner['legs']): string =>
  l === null ? 'usage rows not read' : `${String(l.rows)} usage rows (${String(l.agent)} agent legs, ${String(l.plain)} no-tools requests)`;

const verifierWords = (v: Runner['verifier']): readonly string[] => {
  if (v === null) return ['task events not read'];
  const sent = total(v.corrections);
  return [
    `refused ${String(v.refusals)}${v.firstRefusal === null ? '' : `, first on ${v.firstRefusal}`}`,
    `corrections ${String(sent)}${sent === 0 ? '' : ` (${named(v.corrections)})`}`,
    ...(v.warnings.length === 0 ? [] : [`warned on its last check: ${v.warnings.map((w) => `${w.check} — ${w.evidence}`).join('; ')}`]),
  ];
};

const reviewWords = (r: NonNullable<Runner['review']>): string => {
  const at = (n: number | null): string => (n === null ? 'not said' : String(n));
  const cost = r.afterDone === null ? 'not read' : named(r.afterDone, (n) => `${String(Math.round(n / THOUSAND))}k`) || 'none';
  const time = `${String(Math.round(r.seconds))} s after its first done${r.settled ? '' : ', unsettled when the arm\'s time ran out'}`;
  return `review: ${String(r.rounds)} verdicts · must-fix ${at(r.mustFix)} at first, ${at(r.open)} at last · ${String(r.fixes)} child fixes · same-session corrections ${at(r.sameSessionCorrections)} · final ${r.state ?? 'unknown'} · ended ${r.endedDone ? 'done' : 'not done'} · ${time} · tokens after its first done: ${cost}`;
};

/** A run stopped at its limit, said the same in the log, the summary's last line and a file read back. */
export const stopLine = (s: NonNullable<Happened['stopped']>): string =>
  `stopped at BENCH_MAX_TOKENS: ${whole(s.booked)} tokens booked against a limit of ${whole(s.limit)}; ${String(s.notStarted)} task run(s) not started`;

const runnerLines = (id: string, r: Runner): readonly string[] => [
  `  ${id} runner: ${[legsWords(r.legs), ...verifierWords(r.verifier)].join(' · ')}`,
  ...(r.review === null ? [] : [`  ${id} ${reviewWords(r.review)}`]),
];

/** The account in short, under a run's own line: in the log as it is measured, and when its file is read back
 *  (`story.ts`). Nothing for what did not happen. */
export const happenedLines = (id: string, h: Happened): readonly string[] => [
  ...(h.hiddenCheck === null ? [] : [`  ${id} hidden check: ${shortForm(h.hiddenCheck)}`]),
  ...(h.unwired === null || h.unwired.length === 0 ? [] : [`  ${id} exported and used by no other source file: ${h.unwired.join(', ')}`]),
  ...(h.runner === null ? [] : runnerLines(id, h.runner)),
  ...(h.stopped === null ? [] : [`  ${id} ${stopLine(h.stopped)}`]),
];
