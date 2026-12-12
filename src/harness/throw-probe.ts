// **Does the failing test reach the change?** (the owner's quality rule, 2026-10-16). A refused report went back to its
// worker on any red test, and a red the change never touched cost a round each time: the worker could not make it pass,
// and the judge read only the test's tail. So, before a failing test is the worker's, it is asked of the code alone:
// in a checkout of the task's head, each changed place — a line added, a cut where old lines were taken out — is given a
// `throw` that runs before its code can (`throw-plant.ts`), and each failing test file runs alone again (`red-alone.ts
// withFiles`). A throw that fires is said in its own marker, and names the line.
//
//   reached, and green on the base → the change broke it: back to the worker, with the lines it reached;
//   reached, red on the base too, and a case it fails with the change green there — by the base run's full names, or,
//     where those cannot be read, by that case run alone by name on the base (`red-alone.ts withCase`) → the
//     change's: back to the worker, with those cases (#1720 failed 8 cases with the change and 1 on the base, #2300 6
//     and 1, and both were held "test unresolved");
//   no throw fired → run alone on the base too, as a reached file is, and ruled by it where it tells: green there, or a
//     case it fails green there, the change broke it — a test that reads code as text runs none of it, so no throw can
//     fire in it (#3172, #3314, #3520, #3561, 2026-10-30: held for a docs path, or taken as unrelated over a red the
//     change wrote);
//   no throw fired, every changed place took one, the run loaded and failed no more than it did, and the base cannot
//     tell → unrelated, the zero-hit proof kept;
//   green alone on the head → load, accepted with that run's counts kept (the owner's rule 9.4; S163);
//   reached, red on the base too, and every case it fails with the change failed there too, by file and full name →
//     based: a red that was already there, unrelated, both case lists kept, and filed once as its own fix (S259; the
//     owner, 2026-10-22: "yes file fix A" — six of ten tasks held "test unresolved" were one such file);
//   a test file the change touched → the change's own only by the cases it wrote: a failing case the base holds as the
//     head does is asked of the base too, and one red there the same way was red before the change (`own-cases.ts`,
//     2026-11-16: the same red was excused or charged by which file a worker put its new tests in);
//   a head that cannot load, while the same check starts on the base → the change broke startup (a SyntaxError it
//     wrote), never unchecked;
//   a file node:test counted as its one failed test because it died before any test of it ran, while the same file
//     ran a test of it on the base → the change's, with the error it died on, on the worker's normal rounds — never
//     startup's one turn (`loadBroke`; walk 5, 2026-11-29: a TypeScript conversion whose imports still named the
//     renamed `.js` files was held "inconclusive — the failing file is the change's own");
//   a file the change renamed → the same file on the base by the name it had there: its text, its run, and its case
//     names read as the head names them (`asHead`), so a red that was already there is never new by its path alone;
//   a probe that cannot load or start independently of the change → could not check, said on the task; its normal
//     checks decide the work;
//   anything else — red on the base where the cases it fails with the change cannot be read, or the base's cannot and
//     none of its cases ran green alone by name there (all red alone is no proof it was red there already), a changed place or path no throw could stand for → inconclusive, and inconclusive is neither: the failure stays
//     unresolved (`recourse.ts`).
//
// **No change at all is not inconclusive** (S183): with no path between base and head there is nothing to probe, and a
// "done" that changed nothing is a false done — the judge's to rule on, as before #444 (`recourse.ts`). A change that
// touched only docs, JSON or tests still compares loading; loaded failures stay inconclusive without code to plant in.
//
// **A run that counted no test did not load**, whatever it exited — a runner that found nothing to run exits 0 — and
// "could not check" carries that run's own last words (S156, 2026-10-16: four files said only "the planted
// run did not load", and nobody could tell from it that the jail had refused the packages).
//
// Where each throw goes, so that no line moves, is `throw-plant.ts`'s.
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renamedIn } from '../core/changes.js';
import type { TestRun } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import { inSeries } from '../core/series.js';
import { saidLines } from '../core/words.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import { clipStart } from '../ui/paint/lay.js';
import type { Git } from '../workers/deps.js';
import { withoutAnsi } from '../workers/filter.js';
import { loadedRunOf, ranNoTest, ranOwnTest, testRunOf, unloadedFile, UNLOADED } from './check-words.js';
import { taskChecks, taskDiffBase, type DeclaredCheck } from './checks.js';
import { runnerIn } from './merge-after.js';
import { failuresOf, heldCases } from './own-cases.js';
import { byName, failedCasesOf, withFiles } from './red-alone.js';
import { git } from './results.js';
import { changedLines, planted, type Changed } from './throw-plant.js';
import { checkoutAt } from './throwaway.js';
import type { Check } from './verify.js';
import { goalRed, goalRedContext, goalRedLine, type GoalRed } from './goal-base.js';

const SHORT = 8;

const CODE = /\.[cm]?[jt]sx?$/u;
const NOT_CODE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|\.d\.[cm]?ts)$/u;
/** A file a throw is planted in: JS or TS that is not a test and not a declaration. */
export const probedIn = (path: string): boolean => CODE.test(path) && !NOT_CODE.test(path);

const HIT = /briefy-throw-probe:([^\s'"]+):(\d+)/gu;
/** Each planted line a run's output says threw, `path:line`, once. */
export const hitsIn = (output: string): readonly string[] => [...new Set([...output.matchAll(HIT)].map((m) => `${m[1] ?? ''}:${m[2] ?? ''}`))];

/** What the probe found of one failing file. `planted`: the throws its run had in; `ran`: what that run counted. */
export type Evidence =
  | GoalRed
  | { readonly kind: 'reachable'; readonly file: string; readonly hits: readonly string[]; readonly why: string }
  | { readonly kind: 'zero'; readonly file: string; readonly planted: number; readonly ran: { readonly passed: number; readonly failed: number } }
  | { readonly kind: 'load'; readonly file: string; readonly ran: TestRun | null; readonly output: string }
  | { readonly kind: 'inconclusive'; readonly file: string; readonly why: string }
  | { readonly kind: 'unavailable'; readonly file: string; readonly why: string }
  | { readonly kind: 'unchanged'; readonly file: string }
  /** The whole check could not start: the same startup error on the base, or tests started there. */
  | { readonly kind: 'startup'; readonly file: string; readonly base: string; readonly error: string }
  | { readonly kind: 'startup-regression'; readonly file: string; readonly base: string; readonly error: string }
  /** Red on the base too, with no new failing case: `base` is that commit, `run` the check's own command, and `cases`
   *  what failed with the change and on the base, by full name. */
  | { readonly kind: 'based'; readonly file: string; readonly base: string; readonly run: string; readonly cases: { readonly head: readonly string[]; readonly base: readonly string[] } };
type Reachable = Extract<Evidence, { readonly kind: 'reachable' | 'startup-regression' }> | (GoalRed & { readonly owner: null });
type Unrelated = Extract<Evidence, { readonly kind: 'zero' | 'load' | 'based' | 'startup' }> | (GoalRed & { readonly owner: string });
type Unavailable = Extract<Evidence, { readonly kind: 'unavailable' }>;
type Unchanged = Extract<Evidence, { readonly kind: 'unchanged' }>;
const unrelatedTo = (e: Evidence): e is Unrelated => e.kind === 'zero' || e.kind === 'load' || e.kind === 'based' || e.kind === 'startup' || (e.kind === 'goal' && e.owner !== null);

/** A runner's startup error, never inferred from missing filenames or an uncounted assertion alone. Vitest/Jest
 *  identify setup and load errors in their output; permissions must name setup or the runner's own files. */
export const startupError = (evidence: string): string | null => {
  const text = withoutAnsi(evidence);
  if (testRunOf(text) !== null) return null;
  const error = text.split('\n').map((line) => line.trim()).find((line) => /^(?:\w*Error(?: \[[A-Z_]+\])?:|Cannot find (?:module|package)\b|Failed to (?:load|resolve)\b|error:.*preload.*not found)/u.test(line));
  if (error === undefined || /^AssertionError\b/u.test(error)) return null;
  const setup = /global[ -]?setup|_initializeGlobalSetup|startup error|failed to load (?:config|module|url)|cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|failed to resolve import|SyntaxError:|preload.*not found/iu.test(text);
  const runnerFile = /\b(?:EPERM|EACCES)\b/u.test(error) && /\.briefy-test\b|[/\\]node_modules[/\\]|[/\\]\.vitest\b|[/\\]\.vite\b/u.test(error);
  return setup || runnerFile ? error : null;
};

const loadLine = (e: Extract<Evidence, { readonly kind: 'load' }>): string =>
  `accepted as load: ${e.file} green alone${e.ran === null ? ` — ${lastWords(e.output)}` : `, ${String(e.ran.passed)} passed`}`;

/** Red on the base too: run whole there (a red that named no file), or with no new failing case. */
const basedLine = (e: Extract<Evidence, { readonly kind: 'based' }>): string => `${e.file}: red on the base ${e.base.slice(0, SHORT)} too, ${e.cases.head.length === 0 ? 'run whole there — not the change’s' : `no new failing case — with the change: ${e.cases.head.join('; ')} · on the base: ${e.cases.base.join('; ')}`}`;
/** One file's evidence, in words. */
export const evidenceLine = (e: Evidence): string => {
  if (e.kind === 'goal') return goalRedLine(e);
  if (e.kind === 'unchanged') return `${e.file}: not probed — the change is empty, no path differs from the base`;
  if (e.kind === 'reachable') return `${e.file} ${e.hits.length > 0 ? `reached the change at ${e.hits.join(', ')}` : 'hit no planted throw'} — ${e.why}`;
  if (e.kind === 'zero') return `${e.file}: 0 hits from ${String(e.planted)} throws planted in the changed lines (${String(e.ran.passed)} passed, ${String(e.ran.failed)} failed with them in)`;
  if (e.kind === 'load') return loadLine(e);
  if (e.kind === 'based') return basedLine(e);
  if (e.kind === 'startup') return `tests could not start here: ${e.error}`;
  if (e.kind === 'startup-regression') return `${e.file}: tests started on the base ${e.base.slice(0, SHORT)}, but could not start with the change: ${e.error}`;
  return `${e.file}: ${UNSETTLED[e.kind]} — ${e.why}`;
};
/** A file the probe did not settle, in words: it could not run, or it ran and could not tell. */
const UNSETTLED: Readonly<Record<'unavailable' | 'inconclusive', string>> = { unavailable: 'could not check', inconclusive: 'inconclusive' };

/** What the evidence makes of the failing tests: unchanged where any found the change empty — the judge's, as nothing
 *  could be probed — the worker's where any reached the change, unrelated only where every one is green alone, has
 *  zero-hit proof or was red on the base with no new failing case. Unavailable probes are unchecked; other missing
 *  or inconclusive evidence stays unresolved. */
export type Ruling =
  | { readonly kind: 'unchanged'; readonly evidence: readonly Unchanged[] }
  | { readonly kind: 'worker'; readonly evidence: readonly Reachable[] }
  | { readonly kind: 'unrelated'; readonly evidence: readonly Unrelated[] }
  | { readonly kind: 'unchecked'; readonly evidence: readonly (Unrelated | Unavailable)[] }
  | { readonly kind: 'unresolved'; readonly evidence: readonly Evidence[] };
export const ruling = (evidence: readonly Evidence[]): Ruling => {
  const empty = evidence.filter((e): e is Unchanged => e.kind === 'unchanged');
  if (empty.length > 0) return { kind: 'unchanged', evidence: empty };
  const reached = evidence.filter((e): e is Reachable => e.kind === 'reachable' || e.kind === 'startup-regression' || (e.kind === 'goal' && e.owner === null));
  if (reached.length > 0) return { kind: 'worker', evidence: reached };
  const unrelated = evidence.filter(unrelatedTo);
  if (evidence.length > 0 && unrelated.length === evidence.length) return { kind: 'unrelated', evidence: unrelated };
  const unavailable = evidence.filter((e): e is Unavailable => e.kind === 'unavailable');
  if (unavailable.length > 0 && unrelated.length + unavailable.length === evidence.length) return { kind: 'unchecked', evidence: evidence.filter((e): e is Unrelated | Unavailable => unrelatedTo(e) || e.kind === 'unavailable') };
  return { kind: 'unresolved', evidence: evidence.filter((e) => !unrelatedTo(e)) };
};

/** A failing file that hit a planted throw, and the cases its clean run failed (`casesOf`). One that hit none carries
 *  `unhit`, what the head alone said of it, until its run on the base rules (`attributed`). `unloaded`: the error its
 *  clean run died on before any test of it ran, where its run with the throws in died so too (`unloadedIn`). */
type Reached = { readonly file: string; readonly hits: readonly string[]; readonly cases: readonly string[] | null; readonly clean: Check; readonly unhit?: Evidence; readonly unloaded?: string };
type Hit = Reached | { readonly file: string; readonly startup: string; readonly dir: string; readonly check?: DeclaredCheck; readonly setup?: true };
type Probed = Hit | Evidence;

/** How much of a run's own last words an inconclusive why carries: its last lines that say anything, cut at the front. */
const LAST_LINES = 3;
const LAST_CELLS = 300;
const lastWords = (said: string): string => {
  const last = saidLines(withoutAnsi(said)).slice(-LAST_LINES).map((l) => l.trim()).join(' / ');
  return last === '' ? 'it said nothing' : `it said last: ${clipStart(last, LAST_CELLS)}`;
};
/** Inconclusive after a run: why, and what that run said last. */
const after = (file: string, why: string, ran: Check, kind: 'inconclusive' | 'unavailable' = 'inconclusive'): Evidence => ({ kind, file, why: `${why} — ${lastWords(ran.evidence)}` });

/** What a run counted, or null where it counted no test and so did not load (`check-words.ts loadedRunOf`). */
const loaded = (ran: Check): TestRun | null => loadedRunOf(ran.evidence);

/** What a clean run alone said its file died of where node counted the file itself as its one failed test
 *  (`check-words.ts unloadedFile`), its paths read from the checkout's root: `dirs` are the checkout, as node prints it
 *  (its real path, `/private/var` for macOS's `/var`) and as it was cut. Only where its run with the throws in, `ran`,
 *  died loading too: one that loaded says the clean run died of a flaky load, never of the change. */
const unloadedIn = ([was, ran]: readonly [Check, Check], file: string, dirs: readonly string[]): { readonly unloaded?: string } => {
  const error = unloadedFile(was.evidence, file);
  return error === null || unloadedFile(ran.evidence, file) === null ? {} : { unloaded: dirs.reduce((said, dir) => said.replaceAll(`file://${dir}/`, '').replaceAll(`${dir}/`, ''), error) };
};

/** Every case a red run failed, by full name (`red-alone.ts failedCasesOf`). Null where the run did not load, where a
 *  FAIL named only its file, or where it named fewer cases than it counted failed: then what failed cannot be told. */
const casesOf = (ran: Check): readonly string[] | null => {
  const counted = loaded(ran);
  const cases = failedCasesOf(withoutAnsi(ran.evidence));
  return counted === null || cases === null || cases.length === 0 || cases.length < counted.failed ? null : cases;
};

/** How many of the places no throw could stand for a zero's why names; the rest are counted. */
const GAPS_SHOWN = 3;
const gapsSaid = (gaps: readonly string[]): string => {
  const more = gaps.length - GAPS_SHOWN;
  return `${gaps.slice(0, GAPS_SHOWN).join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`;
};

/** A run with no throw fired, read against the clean one, which loaded and was red: zero-hit proof where it loaded too
 *  and failed no more, and every changed place took a throw — `gaps`, the places and paths none could stand for, are
 *  where the change may have run unseen. */
const unhit = (file: string, o: { readonly clean: TestRun; readonly ran: Check; readonly planted: number; readonly own: boolean; readonly gaps: readonly string[] }): Evidence => {
  const now = loaded(o.ran);
  if (now === null) return after(file, 'the planted run did not load', o.ran, 'unavailable');
  if (now.failed > o.clean.failed) return after(file, 'it failed more with the throws in, and none said so', o.ran);
  if (o.own) return after(file, 'the failing file is the change’s own, and no changed code ran', o.ran);
  if (o.gaps.length > 0) return after(file, `no throw could stand for ${gapsSaid(o.gaps)}, so zero hits prove nothing`, o.ran);
  return { kind: 'zero', file, planted: o.planted, ran: { passed: now.passed, failed: now.failed } };
};

type Of = { readonly head: string; readonly base: string; readonly check: DeclaredCheck; readonly files: readonly string[]; readonly startup?: { readonly error: string; readonly dir: string }; readonly goal?: ReturnType<typeof goalRedContext> };
/** What runs a check in a checkout: jailed, every line it printed kept (`merge-after.ts runnerIn`). A test hands in one
 *  of its own where a jail cannot be had inside the jail it runs in. */
export type Runs = (dir: string) => Result<(c: DeclaredCheck) => Promise<Check>, string>;
const jailed: Runs = (dir) => runnerIn(dir, { whole: true });
/** The git a probe's checkouts are cut by, the repo they are cut from, and what runs a check in one. */
type In = { readonly git: Git<string>; readonly repo: string; readonly runs: Runs };
/** The diff's places to plant in, by path; every path it touches; the paths no throw can stand for; and, by where each
 *  file it renamed went, where that file was (`changes.ts renamedIn`). */
type Diffed = { readonly plant: ReadonlyMap<string, Changed>; readonly own: ReadonlySet<string>; readonly gaps: readonly string[]; readonly from: ReadonlyMap<string, string> };

/** Without a planted throw, compare loading on the base even if the clean run exited zero. */
const uncounted = (file: string, was: Check, o: { readonly dir: string; readonly check: DeclaredCheck; readonly count: number }): Probed =>
  was.ok && o.count > 0 ? after(file, 'the run alone did not load', was, 'unavailable') : { file, startup: startupError(was.evidence) ?? was.evidence, dir: o.dir, check: { ...o.check, run: withFiles(o.check.run, [file]) }, ...(was.execution?.setupFailed.includes(file) === true ? { setup: true } : {}) };

/** Green alone wherever it ran a test, counted here or not (`check-words.ts ranNoTest`); with no throw to plant, not
 *  where it counted none and said it loaded nothing or could not start — that is compared on the base (`uncounted`).
 *  A run that counted tests loaded, whatever its test names or logs say. */
const greenAlone = (was: Check, count: number): boolean =>
  was.ok && !ranNoTest(was) && !(count === 0 && loaded(was) === null && (startupError(was.evidence) !== null || UNLOADED.test(withoutAnsi(was.evidence))));

/** Each failing file run alone at the head, clean and then with the throws in: a hit, or what its run says. */
const atHead = async ({ git, repo, runs }: In, o: Of, { plant, own, gaps }: Diffed): Promise<readonly Probed[]> => {
  const all = (why: string): readonly Evidence[] => o.files.map((file) => ({ kind: 'unavailable', file, why }));
  const out = await checkoutAt(git, repo, o.head);
  if (!out.ok) return all(`no checkout of the head: ${out.error}`);
  try {
    const { dir } = out.value;
    const run = runs(dir);
    if (!run.ok) return all(run.error);
    if (o.startup !== undefined) {
      const ran = await run.value(o.check);
      const error = ran.ok ? null : startupError(ran.evidence);
      return error === null || startupKey(error, dir) !== startupKey(o.startup.error, o.startup.dir) ? [after(o.check.name, 'the startup failure did not repeat on the head', ran, loaded(ran) === null ? 'unavailable' : 'inconclusive')] : [{ file: o.check.name, startup: o.startup.error, dir: o.startup.dir }];
    }
    const texts = await Promise.all([...plant].map(async ([path, changed]) => ({ path, ...planted(await readFile(join(dir, path), 'utf8'), path, changed) })));
    const missed = [...gaps, ...texts.flatMap((t) => t.missed.map((n) => `${t.path}:${String(n)}`))];
    const live = texts.filter((t) => t.at.length > 0);
    const count = live.reduce((n, t) => n + t.at.length, 0);
    const alone = (file: string): Promise<Check> => run.value({ ...o.check, run: withFiles(o.check.run, [file]) });
    const clean = await inSeries(o.files, alone);
    const dirs = [await realpath(dir).catch(() => dir), dir];
    await Promise.all(live.map((t) => writeFile(join(dir, t.path), t.text)));
    return await inSeries([...o.files.entries()], async ([i, file]): Promise<Probed> => {
      const was = clean[i];
      if (was === undefined) return { kind: 'inconclusive', file, why: 'it was not run alone' };
      const counted = loaded(was);
      if (greenAlone(was, count)) return { kind: 'load', file, ran: counted, output: was.evidence };
      if (counted === null) return uncounted(file, was, { dir, check: o.check, count });
      const none = (said: Evidence, unloaded: { readonly unloaded?: string } = {}): Reached => ({ file, hits: [], cases: casesOf(was), clean: was, unhit: said, ...unloaded });
      if (count === 0) return none({ kind: 'inconclusive', file, why: plant.size === 0 ? 'the change adds no code a throw can be planted in' : 'no changed line takes a planted throw' });
      const ran = await alone(file);
      const unloaded = unloadedIn([was, ran], file, dirs);
      const hits = hitsIn(ran.evidence);
      if (hits.length > 0) return { file, hits, cases: casesOf(was), clean: was, ...unloaded };
      const said = unhit(file, { clean: counted, ran, planted: count, own: own.has(file), gaps: missed });
      // Green with every throw in, the head's red did not come back: its verdict stands, never the base's (a flaky red).
      return ran.ok && loaded(ran)?.failed === 0 ? said : none(said, unloaded);
    });
  } finally {
    await out.value.drop();
  }
};

/** A reached file as the worker's: where it hit, and why that makes it the change's. */
const reach = (h: Reached, why: string): Evidence => ({ kind: 'reachable', file: h.file, hits: h.hits, why });

/** Checkout roots and the runner's per-process scratch suffix differ between otherwise identical startup errors. */
const startupKey = (error: string, dir: string): string => error.replaceAll(dir, '<checkout>').replace(/\.briefy-test\.\d+/gu, '.briefy-test.<pid>');
const startupOnBase = (h: Extract<Hit, { readonly startup: string }>, ran: Check, o: Of, dir: string): Evidence => {
  const error = ran.ok ? null : (startupError(ran.evidence) ?? ran.evidence);
  if (error !== null && startupKey(error, dir) === startupKey(h.startup, h.dir)) return h.check !== undefined && h.setup !== true && startupError(h.startup) === null
    ? after(h.file, 'the run alone did not load on the base either', ran, 'unavailable')
    : { kind: 'startup', file: h.file, base: o.base, error: h.startup };
  if (loaded(ran) !== null) return { kind: 'startup-regression', file: h.file, base: o.base, error: h.startup };
  return after(h.file, 'the base did not start tests or show the same startup error', ran, 'unavailable');
};

/** **A file the change left unable to load** (walk 5, 2026-11-29): its run alone died at the head before any test of it
 *  ran (`unloaded`) — node counts that as a failed test, so it read as a loaded red, held "inconclusive" or even taken as
 *  zero hits — while the same file, `file` on the base, ran a test of it there (`check-words.ts ranOwnTest`): the
 *  change's, with the error it died on. Reached, as any red the change made is, so the worker's normal rounds hold —
 *  never startup's one turn, which held a worker mending one importer of an export it dropped while it mended the next.
 *  A base where it dies too, however it said so, or that ran nothing, proves nothing: null, and the file is ruled as it
 *  always was. */
const loadBroke = (h: Reached, ran: Check, file: string): Evidence | null =>
  h.unloaded === undefined || !ranOwnTest(ran.evidence, file) ? null : reach(h, `it cannot load with the change, and loads on the base: ${h.unloaded}`);

/** A name on the base as the head says it: a file's (`attributed`'s `was`), or a case's (`asHead`). */
type Named = (c: string) => string;
/** A base run's case name as the head names it: where the change renamed the file from `was`, the base says
 *  `was > suite > case` of what the head says `file > suite > case` (`red-alone.ts failedCasesOf`). That file's own
 *  prefix alone: a name of any other file stays as it is. */
const asHead = (file: string, was: string): Named => (c) => (c.startsWith(`${was} > `) ? `${file}${c.slice(was.length)}` : c);

/** A reached file's run alone on the base: green there, the change broke it; red there and a case it fails with the
 *  change green there, by the base run's full names or, where those cannot be read, by name alone (`byName`), that
 *  case is the change's; every case red there too by the base run's names, a red that was already there (S259);
 *  anything else, inconclusive. */
const onBase = async (h: Reached, ran: Check, o: Of, alone: { readonly run: (c: DeclaredCheck) => Promise<Check>; readonly check: DeclaredCheck; readonly named: Named }): Promise<Evidence> => {
  // Green on the base only where it counted tests there: a run that loaded nothing proves nothing of the base.
  if (loaded(ran) === null) return after(h.file, 'it reached the change, but its run on the base did not load', ran, 'unavailable');
  if (ran.ok) return reach(h, 'green on the base, red with the change');
  const head = h.cases;
  // What it fails with the change unread is nothing to run by name: which of its cases the change broke cannot be told.
  if (head === null) return after(h.file, 'it reached the change, but it is red on the base too', ran);
  const read = casesOf(ran)?.map(alone.named) ?? null;
  const green = read === null ? [await byName(head, alone)].filter((c): c is string => c !== null) : head.filter((c) => !read.includes(c));
  if (green.length > 0) return reach(h, `red on the base too, but only with the change: ${green.join('; ')}`);
  if (read === null) return after(h.file, 'it reached the change, but it is red on the base too, and none of its failing cases ran green alone by name there', ran);
  return { kind: 'based', file: h.file, base: o.base, run: o.check.run, cases: { head, base: read } };
};

/** Historical comparisons use the same isolated runner as the head and base, without planting another probe. */
const runAt = async ({ git, repo, runs }: In, sha: string, check: DeclaredCheck): Promise<Check | null> => {
  const out = await checkoutAt(git, repo, sha);
  if (!out.ok) return null;
  try {
    const run = runs(out.value.dir);
    return run.ok ? await run.value(check) : null;
  } finally {
    await out.value.drop();
  }
};

/** **A red that named no file, run whole on the base**: red there too, it is no fault of the change's; green there, it is
 *  the change's. Null where the base could not be run. */
const wholeOnBase = async (i: In, o: Of): Promise<Evidence | null> => {
  const ran = await runAt(i, o.base, o.check); if (ran === null) return null;
  return ran.ok ? { kind: 'reachable', file: o.check.name, hits: [], why: `green on the base ${o.base.slice(0, SHORT)}, red with the change` } : { kind: 'based', file: o.check.name, base: o.base, run: o.check.run, cases: { head: [], base: [] } };
};

/** What a file no throw hit is: what its base run rules where that run tells — the change's, red there already, or a
 *  goal's — and what the head alone said where it cannot. A test the change wrote is never red there already or a
 *  goal's: only the change's, or what the head said. */
const baseOr = (h: Hit, e: Evidence, own: ReadonlySet<string>): Evidence => {
  if ('startup' in h || h.unhit === undefined || e.kind === 'reachable') return e;
  return !own.has(h.file) && (e.kind === 'based' || e.kind === 'goal') ? e : h.unhit;
};

/** A reached failure in a test file the change touched, on the head's word alone: the change's own. */
const ownSaid = (h: Reached): Evidence => reach(h, 'the test is the change’s own');

/** A changed test file's failing cases that the change did not write, by file (`own-cases.ts heldCases`): the base —
 *  by the file's name there, `was`, where the change renamed it — holds each as the head does. A file with none is not named, and stays the change's own whole. */
const heldIn = async ({ git, repo }: Pick<In, 'git' | 'repo'>, o: Of, hit: readonly Hit[], { own, was }: { readonly own: ReadonlySet<string>; readonly was: Named }): Promise<ReadonlyMap<string, readonly string[]>> => {
  const read = await Promise.all(hit.map(async (h): Promise<readonly [string, readonly string[]]> => {
    if ('startup' in h || h.cases === null || !own.has(h.file)) return [h.file, []];
    const [base, head] = [await git(repo, ['show', `${o.base}:${was(h.file)}`]), await git(repo, ['show', `${o.head}:${h.file}`])];
    return [h.file, base.ok && head.ok ? heldCases({ base: base.value, head: head.value }, h.cases) : []];
  }));
  return new Map(read.filter(([, held]) => held.length > 0));
};

/** **A changed test file's run on the base, by the cases the change did not write** (2026-11-16, `own-cases.ts`): one
 *  that fails there too, by its full name and with the same first error, was red before the change. Every failing case
 *  so, the file is `based`, as a file the change never touched is; some, the rest are named as the change's. The base's
 *  names are read as the head's (`named`, `asHead`): a renamed file's cases are its own on both sides. Null where
 *  none is — green there, another error, a base that did not run it, a file with no such case — and the file is ruled
 *  as it was before this asked. */
const heldOnBase = (h: Reached, ran: Check, o: Of, { held, named }: { readonly held: readonly string[]; readonly named: Named }): Evidence | null => {
  const [now, was] = [failuresOf(h.clean.evidence), new Map([...failuresOf(ran.evidence)].map(([c, error]) => [named(c), error]))];
  const before = held.filter((c) => was.has(c) && was.get(c) === now.get(c));
  const mine = (h.cases ?? []).filter((c) => !before.includes(c));
  if (before.length === 0) return null;
  if (mine.length > 0) return reach(h, `red on the base too, but only with the change: ${mine.join('; ')}`);
  return { kind: 'based', file: h.file, base: o.base, run: o.check.run, cases: { head: before, base: [...was.keys()] } };
};

/** Whose a reached failure is: a test the change wrote is its own; any other must be green on the base to be. A file no
 *  throw hit is run on the base whoever's it is: zero hits are no proof in a test that reads code as text. **A test the
 *  change wrote is a case, never a whole file** (`heldIn`): a file it touched whose failing cases it left alone is run
 *  on the base too, and only that run can clear one (`heldOnBase`). */
const attributed = async ({ git, repo, runs }: In, o: Of, hit: readonly Hit[], { own, from }: Pick<Diffed, 'own' | 'from'>): Promise<readonly Evidence[]> => {
  // The same file on the base: where the change renamed it, by the name it had there, never a path the base lacks.
  const was = (file: string): string => from.get(file) ?? file;
  const held = await heldIn({ git, repo }, o, hit, { own, was });
  const alone = (file: string): DeclaredCheck => ({ ...o.check, run: withFiles(o.check.run, [was(file)]) });
  // Reached, in a file the change touched: the change's on the head's word, unless the base clears a case of it.
  const reachedOwn = (h: Reached): boolean => h.unhit === undefined && own.has(h.file);
  const theirs = hit.filter((h) => 'startup' in h || !reachedOwn(h) || held.has(h.file));
  const mine = hit.flatMap((h) => (!('startup' in h) && reachedOwn(h) && !held.has(h.file) ? [ownSaid(h)] : []));
  if (theirs.length === 0) return mine;
  const unrun = (h: Hit, why: string): Evidence => (!('startup' in h) && reachedOwn(h) ? ownSaid(h) : baseOr(h, { kind: 'unavailable', file: h.file, why }, own));
  const out = await checkoutAt(git, repo, o.base);
  if (!out.ok) return [...mine, ...theirs.map((h) => unrun(h, `no checkout of the base: ${out.error}`))];
  try {
    const run = runs(out.value.dir);
    const based = await inSeries(theirs, async (h): Promise<Evidence> => {
      if (!run.ok) return unrun(h, run.error);
      if ('startup' in h) return startupOnBase(h, await run.value(h.check === undefined ? o.check : alone(h.file)), o, out.value.dir);
      const [check, named] = [alone(h.file), asHead(h.file, was(h.file))];
      const [ran, kept] = [await run.value(check), held.get(h.file)];
      const cleared = kept === undefined ? null : heldOnBase(h, ran, o, { held: kept, named });
      if (cleared !== null) return cleared;
      if (reachedOwn(h)) return ownSaid(h);
      return loadBroke(h, ran, was(h.file)) ?? baseOr(h, (await goalRed(git, repo, { goal: o.goal ?? null, file: h.file, sha: o.base, head: h.clean, base: ran, run: o.check.run, runAt: (sha) => runAt({ git, repo, runs }, sha, check) })) ?? await onBase(h, ran, o, { run: run.value, check, named }), own);
    });
    return [...mine, ...based];
  } finally {
    await out.value.drop();
  }
};

/** Every path a change touches, and the places in its code: the lines of code paths alone, since what is not code is a
 *  path, never read line by line. #2339 (2026-10-28) wrote frames and pictures, its diff was over git's 16 MB, and every
 *  file it failed was inconclusive. */
const changeOf = async (git: Git<string>, repo: string, o: Of): Promise<Result<{ readonly paths: readonly string[]; readonly lines: ReadonlyMap<string, Changed> }, string>> => {
  const named = await git(repo, ['diff', '--name-only', '-z', '--no-renames', `${o.base}..${o.head}`]);
  if (!named.ok) return named;
  const paths = named.value.split('\0').filter((p) => p !== '');
  const code = paths.filter(probedIn);
  if (code.length === 0) return ok({ paths, lines: new Map() });
  const diff = await git(repo, ['--literal-pathspecs', '-c', 'core.quotePath=false', 'diff', '--no-renames', '-U0', `${o.base}..${o.head}`, '--', ...code]);
  return diff.ok ? ok({ paths, lines: changedLines(diff.value).lines }) : diff;
};

/** The isolated throw-probe of one red test check's failing files, between `base` and `head`: evidence for each file,
 *  in the order given. What cannot run is unavailable; a run that cannot attribute a failure is inconclusive. `repo` is any checkout of
 *  the repo: the throwaways are cut from the main one (`throwaway.ts checkoutAt`). */
export const throwProbe = async (git: Git<string>, repo: string, o: Of, runs: Runs = jailed): Promise<readonly Evidence[]> => {
  if (o.startup !== undefined) o = { ...o, files: [o.check.name] };
  if (o.files.length === 0) { const whole = await wholeOnBase({ git, repo, runs }, o); return whole === null ? [] : [whole]; }
  const change = await changeOf(git, repo, o);
  if (!change.ok) return o.files.map((file) => ({ kind: 'unavailable', file, why: `the diff was not read: ${change.error}` }));
  const { paths, lines: plant } = change.value;
  if (paths.length === 0) return o.files.map((file): Evidence => ({ kind: 'unchanged', file }));
  // A path with no place to plant in — a deleted code file, a binary, a README, a JSON file — may have run unseen. A
  // test and a declaration are none: a declaration runs nothing, and a failing test the change wrote is its own.
  const gaps = paths.filter((p) => !NOT_CODE.test(p) && !plant.has(p));
  const own = new Set(paths);
  const from = await renamedIn(git, repo, `${o.base}..${o.head}`);
  // Every failing file is probed, however many there are, as every red file runs alone (`red-alone.ts aloneGroups`,
  // S253); a file green alone costs its one clean run. A cut at four files gave the rest no verdict and held the task:
  // 14 holds on 7 tasks, 10-16 → 10-22, each of 5 to 14 failing files.
  const at = await atHead({ git, repo, runs }, o, { plant, own, gaps, from });
  const hit = at.flatMap((p) => ('kind' in p ? [] : [p]));
  const reached = await attributed({ git, repo, runs }, o, hit, { own, from });
  return at.map((p) => ('kind' in p ? p : (reached.find((e) => e.file === p.file) ?? ({ kind: 'inconclusive', file: p.file, why: 'not attributed' } satisfies Evidence))));
};

/** The probe a refused report is asked of: a task's red test checks, each with the files it named. */
export type Probe = (taskId: string, red: readonly { readonly name: string; readonly failing: readonly string[]; readonly startup?: string }[]) => Promise<readonly Evidence[]>;

/** A task's checkout and fork point as a lease names them, or null where its row has either missing. */
const leaseOf = (row: Pick<TaskRow, 'worktree' | 'base'>): { readonly worktree: { readonly path: string; readonly base: string } } | null =>
  row.worktree === null || row.worktree === '' || row.base === null || row.base === '' ? null : { worktree: { path: row.worktree, base: row.base } };

/** The probe on a task's own checkout: its head against the base its diff is read from, by the checks it is gated by.
 *  **Cut from the repo the task belongs to, never from its checkout** (S156, 2026-10-16): the checkout lives under
 *  Briefy's home, and a throwaway cut from it linked its packages from there, where the jail reads nothing — every run
 *  "did not load". The head and base are commits of the store the two share, so the repo has them. */
export const probeOn =
  (store: Pick<Store, 'tasks' | 'goal' | 'goalTasks' | 'events' | 'recent'>, runs: Runs = jailed): Probe =>
  async (taskId, red) => {
    const files = (c: Parameters<Probe>[1][number]): readonly string[] => c.startup !== undefined || c.failing.length === 0 ? [c.name] : c.failing;
    const none = (why: string): readonly Evidence[] => red.flatMap((c) => files(c).map((file): Evidence => ({ kind: 'unavailable', file, why })));
    const row = taskRows(store).find((r) => r.id === taskId);
    const lease = row === undefined ? null : leaseOf(row);
    if (row === undefined || lease === null) return none('the task has no checkout or base');
    const cwd = lease.worktree.path;
    const repo = row.repo === null || row.repo === '' ? cwd : row.repo;
    const [head, base, at] = [await git(cwd, ['rev-parse', 'HEAD']), await taskDiffBase(lease, row), await taskChecks(lease, row)];
    if (!head.ok || !base.ok || !at.ok) return none([head, base, at].flatMap((r) => (r.ok ? [] : [r.error])).join('; '));
    const goal = goalRedContext(store, row);
    const each = await inSeries(red, (c) => {
      const check = at.value.checks.find((d) => d.name === c.name);
      return check === undefined ? Promise.resolve(files(c).map((file): Evidence => ({ kind: 'unavailable', file, why: `no declared check named ${c.name}` }))) : throwProbe(git, repo, { head: head.value.trim(), base: base.value, check, files: c.failing, goal, ...(c.startup === undefined ? {} : { startup: { error: c.startup, dir: cwd } }) }, runs);
    });
    return each.flat();
  };
