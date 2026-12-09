// What the ask is *about* — the object of the line, never only its verb (T59).
//
// The developer drive, 2026-09-21. *"add a test file for slugify"* came back with `slugify(123)` throwing a
// TypeError, a README line and a second test file — against the spec's own *Out of scope: slugify implementation
// changes*. Nothing had gone wrong inside a worker. Every `implement` line got the six template omissions (empty
// state, refuse bad input, report the error, a test covering the path, a docs line, carry a type); the tester
// turned them into failing tests; and the builder had to make them pass, which took a file the task had put out
// of scope. *"add an MIT LICENSE"* was read `large`, and `large` bought it thirteen acceptance lines, a tester of
// its own and a 48-line test pinning the licence byte for byte.
//
// The verb was the whole of what was ever read — fix, refactor, else implement. A line whose object is a test
// file, a LICENSE or a README is none of the three: there is no new path for an empty state to render, no input
// to refuse, and a test covering the test *is* the test. So the object is read here, once, and three readers ask
// it: the omission list and the tester's leg (`spec.ts`), and the judge's size ceiling (`arbiter.ts`).
//
// The second half of this file is the other direction of the same rule (T59 row 2): what an `Out of scope:` line
// forbids, read in the same vocabulary as what an omission line is about, so "the scope wins" is a lookup rather
// than an opinion. One vocabulary, read from both sides (R7).
import { parseBriefLine, type Mode } from '../core/intent.js';
import { isTestFile } from './hollow.js';

/** What kind of change a line asks for. `tests` and `text` are the two whose object is not production code: a
 *  test file, which the repo's runner already runs, and a file its checks never run at all. */
export type Shape = 'implement' | 'fix' | 'refactor' | 'tests' | 'text' | 'none';

/** A file this repo's checks do not run: prose, a licence, a changelog. Read from the name, as `isTestFile` is —
 *  a repo that really does compile its docs says so in a check, and a check is what decides a tester. */
const TEXT_NAME = /\.(?:md|markdown|mdx|txt|rst|adoc)$|(?:^|\/)(?:licen[cs]e|copying|notice|authors|contributors|changelog|readme)$/iu;
export const isTextFile = (path: string): boolean => TEXT_NAME.test(path);

/** A path as a line spells one: `src/a.ts`, `test/slug.test.js`, `README.md` — a slash, or a dotted extension. A
 *  bare word is never a path, or "slugify" in "a test file for slugify" would be one and every line would read
 *  as code. Each is read from the start of its run (row 41): a path from the first of its characters, a file name from
 *  its run's first word — every later start in a run reads to the same end, and one long word cost its square. */
const PATH = /(?<![\w@.-])[\w@.-]+(?:\/[\w@.-]+)+|\b\w(?<!\w[.-]*\w)[\w.-]*\.[a-z]{1,6}\b/giu;
export const pathsIn = (text: string): readonly string[] => [...text.matchAll(PATH)].map((m) => m[0]);

/** The words a line uses for a file it names no path for: "add an MIT LICENSE", "a test file for slugify". */
const TEXT_WORD = /\b(?:licen[cs]es?|readmes?|changelogs?|docs?|documentation|notice|authors)\b/iu;
const TESTS_WORD = /\b(?:tests?|specs?)\b/iu;
/** …and the words that say the object is code whatever else the part happens to mention. "Write a README
 *  section on how to run the tests" is prose; "add a --json flag" is not, and neither is a helper or an
 *  endpoint. Read before the file words, so a line that asks for both asks for code. */
const CODE_WORD = /\b(?:functions?|helpers?|endpoints?|routes?|flags?|commands?|cli|class|classes|modules?|components?|api|migrations?|servers?|parsers?|handlers?|hooks?|bugs?|crash|regression|features?|buttons?|screens?|pages?)\b/iu;

/** **A test word inside a command names the runner, not the object.** Measured on the lines this owner has
 *  actually filed (56 of them, 2026-09-22): none changes under this rule, and four lines that read wrongly
 *  without it come right — "add a workflow file that runs npm test on push" is a config file, "add a github
 *  action that runs the tests nightly" is a workflow, and neither is a task about writing tests. Masked before
 *  the words are read; a line that names a real test *path* never reaches here, because a path outranks a word. */
const RUNNER_PHRASE = /\b(?:npm|yarn|pnpm|npx|node|go|cargo|bun|make|pytest|vitest|jest|mocha|run|runs|running)\s+(?:run\s+)?(?:the\s+)?(?:tests?|specs?)\b/giu;

/** What one clause of a line is about, or nothing where it names no object at all. */
type Object_ = 'tests' | 'text' | 'code';

const objectIn = (clause: string): Object_ | null => {
  const paths = pathsIn(clause);
  if (paths.length > 0) return paths.every(isTestFile) ? 'tests' : paths.every(isTextFile) ? 'text' : 'code';
  const part = clause.replaceAll(RUNNER_PHRASE, ' ');
  if (CODE_WORD.test(part)) return 'code';
  const text = TEXT_WORD.exec(part);
  const tests = TESTS_WORD.exec(part);
  if (text === null) return tests === null ? null : 'tests';
  // Both named: the one named **first** is the object and the other modifies it — "a README section on how to
  // run the tests" is a README; "a test file for the docs command" is a test file.
  return tests === null || text.index < tests.index ? 'text' : 'tests';
};

/** A line is read clause by clause, because one clause of code is enough to make the whole line code: "add
 *  tests and fix the parser" must keep every omission the parser's half earns. */
const CLAUSES = /\band\b|[,;]/iu;

/** What the whole line is about: code where any clause is, and otherwise the weakest reading of the rest —
 *  `tests` over `text`, since a test file is code that a runner runs and a licence is not. */
export const objectOf = (task: string): Object_ | null => {
  const seen = task.split(CLAUSES).map(objectIn).filter((o): o is Object_ => o !== null);
  if (seen.length === 0) return null;
  if (seen.includes('code')) return 'code';
  return seen.includes('tests') ? 'tests' : 'text';
};

const FIX = /^(?:please\s+)?(?:fix|repair|correct|debug)\b|\bbug\b|\bbroken\b|\bregression\b/iu;
const REFACTOR = /^(?:please\s+)?(?:refactor|rewrite|restructure|rename|extract|tidy|clean up|simplify)\b/iu;

/** The shape, object first and verb second. The task's own text, never its clauses: a `Done when:` that happens
 *  to say "the bug is gone" is not what makes the line a fix (`core/intent.ts parseBriefLine`). */
export const shapeOf = (line: string, mode: Mode): Shape => {
  if (mode !== 'implement') return 'none';
  const { task } = parseBriefLine(line);
  const object = objectOf(task);
  if (object === 'tests' || object === 'text') return object;
  if (FIX.test(task)) return 'fix';
  return REFACTOR.test(task) ? 'refactor' : 'implement';
};

/** Whether this shape's task writes code the repo's own runner can be pointed at — which is what a tester is
 *  for. A tester asked to write the acceptance tests for "add a test file" is asked to write the task. */
export const writesCode = (shape: Shape): boolean => shape === 'implement' || shape === 'fix' || shape === 'refactor';

/** How big a line may be read as, by what it is about — or no ceiling at all, which is every ordinary line.
 *
 *  The judge's own words for `trivial` are "a line of docs, a string, a config value … nothing a test would be
 *  written for", which is a LICENSE exactly; it read #3 as `large` all the same, and the model half never
 *  widens the code half (`arbiter.ts`). A test file is code and keeps `small`: what a test file may not be is
 *  the `large` that earns a session review and a tester for the tests. */
export const ceilingFor = (line: string): 'trivial' | 'small' | null => {
  const shape = shapeOf(line, 'implement');
  if (shape === 'text') return 'trivial';
  return shape === 'tests' ? 'small' : null;
};

// ── what the scope forbids ───────────────────────────────────────────────────────────────────────────────────

/** The four things an omission line can ask for, and the four an `Out of scope:` line can rule out. Deliberately
 *  coarse: the list is read on both sides by the same table, and a fifth kind nobody can spell on both sides
 *  would be a kind that never matches. */
export type About = 'behaviour' | 'tests' | 'docs' | 'types';

/** The words for three of the kinds, read on a third side too: a request that uses them asks for the usual omission
 *  line of that kind (`spec.ts`, decision 26). */
export const DOCS = /\bdocs?\b|documentation|readme|changelog/iu;
export const TESTS = /\btests?\b|\bspecs?\b/iu;
export const TYPES = /\btypes?\b|\btyped\b|`any`/iu;

/** What an omission line asks for. `behaviour` is the default — an empty state, a refused input, an error the
 *  caller can see are all one kind: the code doing something it did not do before. */
const ABOUT: readonly (readonly [About, RegExp])[] = [
  ['docs', DOCS],
  ['tests', TESTS],
  ['types', TYPES],
];
export const aboutOf = (shall: string): About => ABOUT.find(([, re]) => re.test(shall))?.[0] ?? 'behaviour';

/** What one `Out of scope:` line rules out. A *kind* named in words rules that kind out; a path rules out only
 *  the kind that path is. A bare source path rules out nothing: "out of scope: the router" says where the task
 *  may not go, not that the new code it does write may skip its empty state. */
const forbiddenBy = (line: string): readonly About[] => {
  const paths = pathsIn(line);
  const kinds: About[] = [];
  if (DOCS.test(line) || paths.some(isTextFile)) kinds.push('docs');
  if (TESTS.test(line) || paths.some(isTestFile)) kinds.push('tests');
  if (/implementation|behaviours?|behaviors?|\blogic\b|functionality|\brefactor/iu.test(line)) kinds.push('behaviour', 'types');
  return kinds;
};

/** Each kind the scope rules out, and the line that ruled it out — the one the developer gets told, so a
 *  dropped omission names the scope it would have contradicted and not merely that it is gone. */
export const forbidden = (outOfScope: readonly string[]): ReadonlyMap<About, string> => {
  const found = new Map<About, string>();
  for (const line of outOfScope) for (const kind of forbiddenBy(line)) if (!found.has(kind)) found.set(kind, line);
  return found;
};
