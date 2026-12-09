// The repo map (task row 52; harness research round 5): a worker spends about a quarter of its turns reading before its
// first edit, so its brief may carry a ranked map of the repo — aider's idea (`repomap.py`, Aider-AI/aider at 5dc9490b):
// rank the files by how much the rest of the repo uses what they define, a PageRank over the reference graph
// (`repo-map-graph.ts`) whose walk starts again at the files the task's words name, and give each file with the names
// the others take from it, the most used first. A bench arm, off by default:
// `BRIEFY_REPO_MAP=1` puts these lines in the brief's `repo map` segment, after the task and out of the cached front;
// unset, nothing is read and not a byte of any brief changes. E162 measures it — `BENCH_ARM=repomap
// BRIEFY_REPO_MAP=1` — on its pass rate and on the builder's reads before its first edit.
//
// **And the tests to run, not the whole suite** (the owner's plan, 2026-10-14, step 5 S1; #184's worker ran all 6,111
// tests to check one change). Ahead of the ranked lines: the test files that import the files this task names and the
// map's top few, off the same graph, and the repo's own test command naming only them (`red-alone.ts withFiles`).
import { pageRank } from '../core/pagerank.js';
import { tryCatch } from '../core/result.js';
import { contentWords, stem } from '../core/tokens.js';
import { declaredChecks } from './checks.js';
import { withFiles } from './red-alone.js';
import { graphAt, type Graph, type Reference } from './repo-map-graph.js';
import { parseSpec } from './spec.js';
import { TEST_FILE } from './steady.js';

/** Names a file's line carries, the most used first. */
const NAMES = 6;
/** What the segment says first: how to read the lines under it. */
const PREFACE = 'Files ranked by how much the rest of the repo uses them, weighted to this task; after each, the names other files import from it.';
/** A reference to a name the task says is worth ten, as aider weighs one (`mentioned_idents`). */
const MENTIONED = 10;
/** The files the task's words point to that the tests are read for, beside the ones it names; the most tests named. */
const FOCUS = 3;
const TESTS = 12;

/** A name's words, lower case and stemmed as a task's are (`core/tokens.ts`): `buildBrief` is build and brief. */
const wordsOf = (name: string): readonly string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((w) => w !== '')
    .map(stem);

/** What a file answers to: its path's words, and its exports' words and whole names. */
const keysOf = (path: string, exports: readonly string[]): ReadonlySet<string> => new Set([...wordsOf(path), ...exports.flatMap((e) => [...wordsOf(e), stem(e.toLowerCase())])]);

/** aider's last step: each file's score shared out over its references by their weight, summed per name it reaches. */
const namesOf = (g: Graph, refs: readonly Reference[], scores: Float64Array): readonly Map<string, number>[] => {
  const out = new Float64Array(g.files.length);
  for (const r of refs) out[r.from] = (out[r.from] ?? 0) + r.weight;
  const named = g.files.map(() => new Map<string, number>());
  for (const r of refs) {
    const names = named[r.to];
    const share = ((scores[r.from] ?? 0) * r.weight) / (out[r.from] ?? 1);
    if (names !== undefined && r.name !== '*') names.set(r.name, (names.get(r.name) ?? 0) + share);
  }
  return named;
};

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const lineOf = (path: string, names: ReadonlyMap<string, number>): string => {
  const top = [...names]
    .sort((a, b) => b[1] - a[1] || byText(a[0], b[0]))
    .slice(0, NAMES)
    .map(([name]) => name);
  return top.length === 0 ? path : `${path}: ${top.join(', ')}`;
};

/** The test files that import a file: the tests a change to it answers to. The spec's pins are read from them too
 *  (`spec-pins.ts`). */
export const testsOf = (g: Graph, at: number): readonly string[] => g.refs.filter((r) => r.to === at && TEST_FILE.test(g.files[r.from] ?? '')).map((r) => g.files[r.from] ?? '');

/** The tests for the files this task names and the map's top ones, and the command that runs only them, where the repo
 *  declares a test check. None where nothing imports them. */
const testLines = (g: Graph, focus: readonly number[], run: string | null): readonly string[] => {
  const tests = [...new Set(focus.flatMap((i) => testsOf(g, i)))].sort(byText).slice(0, TESTS);
  if (tests.length === 0) return [];
  return [`Tests that import the files this task is about: ${tests.join(', ')}`, ...(run === null ? [] : [`Run only them, never the whole suite: ${withFiles(run, tests)}`])];
};

/** The graph ranked for a line: the weighted references, each file's score, the files in score order, and the top few
 *  the line's own words point to — never a test, and none for a line that points to none, whose tests would be noise. */
const rankedFor = (g: Graph, line: string): { readonly refs: readonly Reference[]; readonly scores: Float64Array; readonly order: readonly number[]; readonly pointed: readonly number[] } => {
  const asked = new Set(contentWords(line).map(stem));
  const personal = g.files.map((path, i) => {
    const keys = keysOf(path, g.exports[i] ?? []);
    return [...asked].filter((w) => keys.has(w)).length;
  });
  const refs = g.refs.map((r) => (asked.has(stem(r.name.toLowerCase())) ? { ...r, weight: r.weight * MENTIONED } : r));
  const scores = pageRank(g.files.length, refs, personal);
  const order = g.files.map((_, i) => i).sort((a, b) => (scores[b] ?? 0) - (scores[a] ?? 0) || byText(g.files[a] ?? '', g.files[b] ?? ''));
  return { refs, scores, order, pointed: order.filter((i) => (personal[i] ?? 0) > 0 && !TEST_FILE.test(g.files[i] ?? '')).slice(0, FOCUS) };
};

/** The files a line's own words point to, the most used first: the map's focus, and what the spec's pins are read
 *  for (`spec-pins.ts`), so the two can never come to mean different files. */
export const pointedAt = (g: Graph, line: string): readonly number[] => rankedFor(g, line).pointed;

/** Every file of the graph, ranked for this line: the tests to run, the preface, then a line a file. The brief's segment
 *  takes what fits, the tests first. */
const mapOf = (g: Graph, line: string, run: string | null): readonly string[] => {
  if (g.files.length === 0) return [];
  const { refs, scores, order, pointed } = rankedFor(g, line);
  const named = namesOf(g, refs, scores);
  const taskFiles = parseSpec(line)?.files.map((f) => g.files.indexOf(f)).filter((i) => i >= 0) ?? [];
  // The files this task is about: the ones its spec names, and the top few its own words point to.
  const focus = [...new Set([...taskFiles, ...pointed])];
  return [...testLines(g, focus, run), PREFACE, ...order.map((i) => lineOf(g.files[i] ?? '', named[i] ?? new Map<string, number>()))];
};

/** The repo's own test command at `base`: the check named test, else none. */
const testRun = async (repo: string, base: string): Promise<string | null> => (await declaredChecks(repo, base)).checks.find((c) => c.name === 'test')?.run ?? null;

/** The map's lines for a line in the tree `base` holds, none where the tree cannot be read: a map is never a reason for
 *  a brief or a plan to fail. The planner reads it too (`planner.ts`, S2). */
export const mapFor = async (o: { readonly repo: string; readonly base: string; readonly line: string }): Promise<readonly string[]> => {
  const graph = await tryCatch(() => graphAt(o.repo, o.base));
  const run = await tryCatch(() => testRun(o.repo, o.base));
  return graph.ok && graph.value !== null ? mapOf(graph.value, o.line, run.ok ? run.value : null) : [];
};

/** The brief's map — none off the bench arm. */
export const repoMap = (o: { readonly repo: string; readonly base: string; readonly line: string }): Promise<readonly string[]> =>
  process.env['BRIEFY_REPO_MAP'] !== '1' || o.base === '' ? Promise.resolve([]) : mapFor(o);
