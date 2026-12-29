// The tests nearest a change (2026-10-14): what the merge gate runs in seconds, and what a room's quiet check runs after
// a turn, where both ran the whole suite — 762 files, ~1,100 s of CPU — and every agent waited on it. Rooms ran it after
// every turn that touched a file, which kept the machine at a load of 30-60 and made every other run slow and flaky.
//
// Nearest first, to a budget: the test files the change touched, the test named after a changed file, then each import
// ring with same-folder importers' own tests first. vitest's own `--changed` follows the whole graph,
// and a dozen changed files reached 297 test files of 762 (hub modules are imported everywhere). What the budget
// leaves is not lost: the merge queue runs the whole suite once (`scripts/gate.sh --full`), and when it is red,
// `suspects` names the merges whose change reaches the red file. As in Google's presubmit/postsubmit split, task
// checks run what is near a change and the queue's full run covers the rest.
//
// Imports are read by pattern, not compiled: a relative `from`, `import(...)`, `vi.mock(...)`, `vi.importActual(...)` or
// `export … from`. A template's blanks stand for any file name; a path built any other way at run time is not seen, and
// the full run still runs that test.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, normalize } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Result } from './core/result.js';
import { summarize } from './core/stats.js';

/** Each file to the files that import it. */
export type Importers = ReadonlyMap<string, ReadonlySet<string>>;

const DURATION = /^\s*[✓❯]\s+(\S+\.test\.tsx?) \(\d+ tests?[^)]*\) (\d+(?:\.\d+)?)ms\b/u;
const durationLines = (log: string): readonly string[] => stripVTControlCharacters(log).split('\n').filter((l) => DURATION.test(l));

/** Per-file vitest durations from a full-run log, including colored and failed-file summaries. */
export const testDurations = (log: string): ReadonlyMap<string, number> => {
  const durations = new Map<string, number>();
  for (const line of durationLines(log)) {
    const match = DURATION.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) durations.set(match[1], Number(match[2]));
  }
  return durations;
};

/** The gate's own folder (`scripts/gate.sh` `state`): its records, its queue's notes and its logs. */
export const gateState = (): string => process.env['BRIEFY_GATE_STATE'] ?? join(homedir(), '.local/state/briefy-gate');
/** Where the per-file timings are kept: the gate's full-run logs (`scripts/gate.sh`), and the jail's beside them. */
export const durationLogs = (): string => join(gateState(), 'logs');
/** A task's test check's timings, as its jail ran them (`keepDurations`). */
export const JAIL_LOG = /^jail-[\w-]+\.log$/u;
const JAIL_LOGS_KEPT = 200;

/** **What a task's test check took in the jail, kept** (S261): its per-file lines, in the logs `near.mts` costs files by,
 *  read there inside the next task's jail as they are here. A host full run timed `tester.test.ts` at a few seconds
 *  and a task's jail took 49 s; 13 checks picked to host timings hit their five-minute cap. The newest 200 are kept; a
 *  write that fails loses a timing, never the check. */
export const keepDurations = (log: string, dir = durationLogs()): void => {
  const lines = durationLines(log);
  if (lines.length === 0) return;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `jail-${String(Date.now())}-${randomUUID()}.log`), `${lines.join('\n')}\n`);
    const kept = readdirSync(dir).filter((f) => JAIL_LOG.test(f)).sort();
    for (const old of kept.slice(0, -JAIL_LOGS_KEPT)) rmSync(join(dir, old), { force: true });
  } catch {
    // A store the jail or a full disk refuses: this check's timings are lost, and the next one keeps its own.
  }
};

const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bvi\.mock\(\s*|\bvi\.importActual(?:<[^\n]*?>)?\(\s*|\bimport\s+)['"`](\.{1,2}\/[^'"`\n]+)['"`]/gu;
const BLANK = /\$\{[^}]*\}/u;
const SOURCE = /\.(?:ts|tsx|mts)$/u;
const isTest = (path: string): boolean => /\.test\.tsx?$/u.test(path);

/** **The browser lane**: the test files that start a real Chrome — each imports its finder or a stand that drives one.
 *  In the suite's one parallel pass they race 800 other files for the cores and go red where they are green alone; they
 *  run after it, two at a time (`near.mts suite`). Read off each file's own imports, so a new one joins by itself. */
const CHROME = /from\s+['"][^'"]*\/(?:chrome-find|browser-stand|own-stand)\.js['"]/u;
export const browserLane = (files: readonly string[], read: (path: string) => string): readonly string[] => files.filter((f) => isTest(f) && CHROME.test(read(f)));

/** The cases that prove a hook on the real CLI: they need the releases that `ci.yml cli-hooks` installs, and run there alone. */
export const hookProofs = (files: readonly string[]): readonly string[] => files.filter((f) => f.endsWith('-hook-proof.test.ts'));

/** What a relative specifier names among the known files: `./x.js` is `x.ts`, `./x.mjs` is `x.mts`, a folder its index. */
const resolved = (from: string, spec: string, known: ReadonlySet<string>): string | null => {
  const p = normalize(join(dirname(from), spec));
  const tries = [p, p.replace(/\.js$/u, '.ts'), p.replace(/\.js$/u, '.tsx'), p.replace(/\.mjs$/u, '.mts'), `${p}.ts`, join(p, 'index.ts')];
  return tries.find((t) => known.has(t)) ?? null;
};

/** Every known file a specifier may name: the one it spells, or each that fits a template around its blanks. */
const namedBy = (from: string, spec: string, known: ReadonlySet<string>): readonly string[] => {
  if (!BLANK.test(spec)) return [resolved(from, spec, known)].filter((t) => t !== null);
  const around = normalize(join(dirname(from), spec)).split(new RegExp(BLANK, 'gu')).map((part) => part.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&'));
  const fits = new RegExp(`^${around.join('[^/]+')}$`, 'u');
  return [...known].filter((k) => fits.test(k) || fits.test(k.replace(/\.tsx?$/u, '.js')));
};

/** What the browser extension is built from. A test that loads the build imports none of it. */
const BUILT_FROM = /^extension\/[^/]+\.(?:ts|js|html|css|svg|png|json)$/u;
/** A file that loads the build, and so reads all of it. */
const LOADS_BUILD = /['"]BRIEFY_TEST_EXTENSION_DIST['"]|['"`][^'"`\n]*\bextension\/dist\b/u;
const partsRead = (text: string, parts: readonly string[]): readonly string[] => (LOADS_BUILD.test(text) ? parts : parts.filter((f) => text.includes(f)));

/** The import graph backwards, over the given source files and what `read` says each holds. */
export const importersOf = (files: readonly string[], read: (path: string) => string): Importers => {
  const sources = files.filter((f) => SOURCE.test(f));
  const known = new Set(sources);
  const by = new Map<string, Set<string>>();
  const parts = files.filter((f) => BUILT_FROM.test(f));
  for (const f of sources) {
    const text = read(f);
    for (const target of [...[...text.matchAll(SPEC)].flatMap((m) => namedBy(f, m[1] ?? '', known)), ...partsRead(text, parts)]) {
      if (target === f) continue;
      const set = by.get(target) ?? new Set<string>();
      set.add(f);
      by.set(target, set);
    }
  }
  return by;
};

/** The test file named after a source file, when there is one: `a/b.ts` → `a/b.test.ts`. */
const twinOf = (path: string, known: (path: string) => boolean): string | null => {
  const twin = path.replace(/\.(tsx?|mts)$/u, '.test.ts');
  return twin !== path && known(twin) ? twin : null;
};

/** One import ring: include same-folder direct importers' own tests first, without waiting for the next ring.
 *  Within a priority, prefer tests importing more of those local importers directly. */
const ring = (files: readonly string[], graph: Importers, local: ReadonlySet<string>, known: (path: string) => boolean): { readonly tests: readonly string[]; readonly next: readonly string[] } => {
  const all = [...new Set(files.flatMap((f) => [...(graph.get(f) ?? [])]))].sort();
  const near = new Set(files.map(dirname));
  const preferred = new Map<string, number>();
  const direct = new Map<string, number>();
  for (const f of files.filter((f) => local.has(f))) {
    for (const t of graph.get(f) ?? []) {
      const priority = -1 - Number(dirname(t) === dirname(f));
      preferred.set(t, Math.min(preferred.get(t) ?? 0, priority));
      direct.set(t, (direct.get(t) ?? 0) + 1);
    }
  }
  const twins = new Set([...files, ...all].filter((f) => local.has(f)).map((f) => twinOf(f, known)).filter((t) => t !== null));
  const tests = [...new Set([...all.filter(isTest), ...twins])].sort();
  const rank = (t: string): number => preferred.get(t) ?? Number(!near.has(dirname(t)));
  return { tests: tests.sort((a, b) => Number(twins.has(b)) - Number(twins.has(a)) || rank(a) - rank(b) || (direct.get(b) ?? 0) - (direct.get(a) ?? 0)), next: all.filter((f) => !isTest(f)) };
};

/** Every test file the change reaches, nearest first: no budget, every ring. */
const reach = (changed: readonly string[], graph: Importers, known: (path: string) => boolean): readonly string[] => {
  const order: string[] = changed.filter((f) => isTest(f) && known(f));
  const sources = changed.filter((f) => !isTest(f));
  for (const f of sources) {
    const twin = twinOf(f, known);
    if (twin !== null) order.push(twin);
  }
  const seen = new Set(sources);
  const local = new Set(sources.flatMap((f) => [...(graph.get(f) ?? [])].filter((g) => dirname(g) === dirname(f))));
  let front = sources;
  while (front.length > 0) {
    const { tests, next } = ring(front, graph, local, known);
    order.push(...tests);
    front = next.filter((f) => !seen.has(f));
    for (const f of front) seen.add(f);
  }
  return [...new Set(order)];
};

/** `durations`: the host's full-run timings. `jail`: a task check's, in the jail it runs in (`keepDurations`). */
type TestBudget = { readonly max: number; readonly ms: number; readonly durations: ReadonlyMap<string, number>; readonly jail?: ReadonlyMap<string, number>; readonly estimate: number; readonly floor?: number };

/** How much slower the jail ran than the host: the median (`core/stats.ts`) of jail/host over the files timed both
 *  ways, 1 where none was. */
const jailRatio = (host: ReadonlyMap<string, number>, jail: ReadonlyMap<string, number>): number => {
  const { p50 } = summarize([...jail].flatMap(([file, ms]) => {
    const on = host.get(file) ?? 0;
    return on > 0 ? [ms / on] : [];
  }));
  return Number.isNaN(p50) ? 1 : p50;
};

/** A nearest-first prefix within the measured time budget and file ceiling; the full run has the rest. Each file costs
 *  what the jail took, else its host time at the jail's median ratio, else the estimate — never under the floor. A file
 *  the whole budget cannot hold is left to the full run and the walk goes on past it: the test rule, put first for any
 *  changed test file, took 154 s in a loaded jail against a 120 s budget, and stopping there picked nothing (2026-10-29).
 *  Where nothing fits at all, the cheapest near file runs: a check that tests nothing near its change says nothing. */
export const nearTests = (changed: readonly string[], graph: Importers, known: (path: string) => boolean, budget: TestBudget): { readonly picked: readonly string[]; readonly left: number; readonly leftOut: readonly string[] } => {
  const all = reach(changed, graph, known);
  const jail = budget.jail ?? new Map<string, number>();
  const ratio = jailRatio(budget.durations, jail);
  const costOf = (file: string): number => {
    const host = budget.durations.get(file);
    return Math.max(jail.get(file) ?? (host === undefined ? budget.estimate : host * ratio), budget.floor ?? 0);
  };
  const picked: string[] = [];
  let spent = 0;
  for (const file of all) {
    const cost = costOf(file);
    if (cost > budget.ms) continue;
    if (picked.length >= budget.max || spent + cost > budget.ms) break;
    picked.push(file);
    spent += cost;
  }
  const cheapest = all.reduce<string | null>((best, file) => (best === null || costOf(file) < costOf(best) ? file : best), null);
  if (picked.length === 0 && cheapest !== null && budget.max > 0) picked.push(cheapest);
  const selected = new Set(picked);
  const leftOut = all.filter((file) => !selected.has(file));
  return { picked, left: leftOut.length, leftOut };
};

type GitRead = (args: readonly string[]) => Promise<Result<string, Error>>;

const GO_TEST = '_test.go';
/** What `./...` skips, so the whole check never runs it. */
const GO_SKIPS = /(?:^|\/)(?:[._][^/]*|testdata|vendor)(?:\/|$)/u;
/** Go compiles a test file into its own package's test alone, and takes packages, each from its own module. */
const goPackages = (tests: readonly string[], exists: (path: string) => boolean): readonly string[] | null => {
  const nested = (dir: string): boolean => dir !== '.' && (exists(join(dir, 'go.mod')) || nested(dirname(dir)));
  if (!exists('go.mod') || tests.some((t) => GO_SKIPS.test(t) || nested(dirname(t)))) return null;
  return [...new Set(tests.map(dirname))].map((dir) => (dir === '.' ? dir : `./${dir}`));
};

/** pytest's default `python_files`, in names git's globs read literally. */
const PYTEST_FILE = /(?:^|\/)(?:test_[\w-]*|[\w-]*_test)\.py$/u;
/** A test module can be imported by another, and two of one name can clash only in a whole run: each name must be the
 *  repository's only one, and no other file may say it. */
const pytestFiles = async (tests: readonly string[], git: GitRead): Promise<readonly string[] | null> => {
  const names = [...new Set(tests.map((t) => basename(t)))];
  const alike = await git(['ls-files', '--', ...names.map((name) => `:(top,glob)**/${name}`)]);
  if (!alike.ok || alike.value.split('\n').length !== names.length) return null;
  const said = await git(['grep', '-lwF', ...names.flatMap((name) => ['-e', basename(name, '.py')]), '--', ':(top)', ...tests.map((t) => `:(top,exclude,literal)${t}`)]);
  // Exit 1 is git's "no match"; any other failure answered nothing.
  return !said.ok && 'code' in said.error && said.error.code === 1 ? tests : null;
};

/** **What a runner is given for a change that is Go or Python test files alone**, or null where the whole check must run.
 *  A changed source is never narrowed: a test named after it does not show that no other test reaches it. Cargo picks
 *  tests by target or test name, never by path, so a Rust change has no words here. */
export const changedTestArgs = async (touched: readonly string[], exists: (path: string) => boolean, git: GitRead): Promise<readonly string[] | null> => {
  if (touched.length === 0 || !touched.every(exists)) return null;
  if (touched.every((path) => path.endsWith(GO_TEST))) return goPackages(touched, exists);
  return touched.every((path) => PYTEST_FILE.test(path)) ? pytestFiles(touched, git) : null;
};

/** The merges whose change reaches a red test file: what to look at first when the full run is red. */
export const suspects = (merges: readonly { readonly id: string; readonly changed: readonly string[] }[], red: readonly string[], graph: Importers, known: (path: string) => boolean): readonly string[] => {
  const wanted = new Set(red);
  return merges.filter((m) => reach(m.changed, graph, known).some((t) => wanted.has(t))).map((m) => m.id);
};

/** How many imports a change stands from a red test file: 0 where it changed the test itself, 1 where it changed a file the
 *  test imports, and so on up the importers; null where it never reaches one. */
const hopsTo = (changed: readonly string[], graph: Importers, red: ReadonlySet<string>): number | null => {
  const seen = new Set(changed);
  for (let ring = changed, hops = 0; ring.length > 0; hops += 1) {
    if (ring.some((file) => red.has(file))) return hops;
    ring = [...new Set(ring.flatMap((file) => [...(graph.get(file) ?? [])]))].filter((file) => !seen.has(file));
    ring.forEach((file) => seen.add(file));
  }
  return null;
};

/** **The likeliest culprits of a red merge-queue round** (`scripts/gate.sh batch`): the entries whose change is a red test
 *  file itself or a file it imports directly — where none is, the ones nearest it, unless `most` hops is the limit (a
 *  known red run first names only an entry that changed the test or a file it imports: `gate.sh known_first`). `suspects`
 *  follows every import, and a test that imports half the harness is reached by nearly every entry: it named four of five
 *  on 2026-10-27, where the red came from the one that changed a file the test imports. */
export const culpritsOf = (entries: readonly { readonly id: string; readonly changed: readonly string[] }[], red: readonly string[], graph: Importers, most = Number.POSITIVE_INFINITY): readonly string[] => {
  const wanted = new Set(red);
  const far = entries.flatMap((e) => {
    const hops = hopsTo(e.changed, graph, wanted);
    return hops === null ? [] : [{ id: e.id, hops }];
  });
  const near = Math.min(most, Math.max(1, Math.min(...far.map((e) => e.hops))));
  return far.filter((e) => e.hops <= near).map((e) => e.id);
};

/** The changed files whose change reaches one of `targets` — a target itself, or a file it imports however far down:
 *  what decides whether an eval that draws from those files has anything to say about the change (S105). */
export const reaching = (changed: readonly string[], graph: Importers, targets: readonly string[]): readonly string[] => {
  const wanted = new Set(targets);
  return changed.filter((f) => hopsTo([f], graph, wanted) !== null);
};

/** The changed files that reach what the evals `names` draw from: their own folders, their cases and the script that
 *  runs them first, else whatever a `run.ts` imports however far down. A file an eval reads at run time by a path built
 *  in code is not seen — the full run after a merge still runs every eval (S105: the merge gate's `screens`). */
export const evalsReached = (changed: readonly string[], graph: Importers, names: readonly string[]): readonly string[] => {
  const own = changed.filter((f) => f === 'scripts/evals.sh' || names.some((e) => f.startsWith(`src/evals/${e}/`) || f === `src/evals/sets/${e}.jsonl`));
  return own.length > 0 ? own : reaching(changed, graph, names.map((e) => `src/evals/${e}/run.ts`));
};
