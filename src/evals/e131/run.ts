// E131 — **a template omission never widens the ask** (T59).
//
// The developer drive, 2026-09-21. *"add a test file for slugify, covering the cases the README documents"* came
// back having changed `src/slugify.js` so that `slugify(123)` throws a TypeError, added a line to the README and
// a second test file — against the spec's own *Out of scope: src/slugify.js implementation changes*, which the
// builder wrote a decision to re-read its way past (drive store seq 283). Nobody's model had misbehaved: every
// `implement` line was given the six template omissions — an empty state, refuse the input, report the error, a
// test covering the path, a docs line, carry a type — the tester turned them into failing tests, and the builder
// had to make them pass. In the same session *"add an MIT LICENSE"* was read `large` (seq 360), which bought a
// text file thirteen acceptance lines, a tester of its own and a 48-line test pinning the licence byte for byte.
//
// So this eval drives the real compiler and the real runner on a fixture repo with a test runner, and asks the
// one question the drive answers wrongly: **what is in the diff.** The worker is a stand-in that does exactly
// what it is handed and no more — it writes the path each acceptance line names, and a line that names no path
// lands where the drive's builder put it, on the production file. What the eval measures is therefore not the
// stand-in but *which lines it is handed*: with the omission list gone, there is nothing left to write there.
//
// The helper case is the control, and the reason the reading is of the line's object rather than of its verb: on
// the same stand, an ordinary implement line still gets its omissions, still gets a tester, and still lands in
// production. A green here with the control red would mean the fixture had simply stopped writing anything.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ok } from '../../core/result.js';
import type { Booted } from '../../harness/boot.js';
import type { Rung } from '../../harness/ladder.js';
import { isTestFile } from '../../harness/hollow.js';
import { pathsIn } from '../../harness/shape.js';
import { parseSpec, type Spec } from '../../harness/spec.js';
import { TESTER_OPENING } from '../../harness/tester.js';
import type { SpawnOptions, WorkerEvent } from '../../workers/adapter.js';
import { commitAll, fixtureRepo, gitSync, headSha } from '../../workers/fixture.js';
import { bootOnLadder, caseGroup, held, OK_COLUMN, oneActAdapter, reportWith, rowOf, runEval, runOne, write, type Checks } from '../kit.js';

/** The production file the drive's builder ended up changing, and the one an omission that names no path of its
 *  own would land on here. It exists in the fixture, so writing it is a change to code that already works. */
const PRODUCTION = 'src/slugify.js';
const TEST_FILE = 'test/slug.test.js';

const REPO = {
  'package.json': JSON.stringify({ name: 'e131', type: 'module', scripts: { test: 'node --test' } }),
  [PRODUCTION]: 'export const slugify = (text) => String(text).trim().toLowerCase().replaceAll(/\\s+/gu, "-");\n',
  'test/base.test.js': "import { test } from 'node:test';\ntest('the suite runs', () => undefined);\n",
  'README.md': '# e131\n\n`slugify` lowercases and hyphenates.\n',
};

/** A test the repo's own runner passes: the stand-in is standing in for a worker that finished, not for one whose
 *  tests are red, and a red suite would fail the verifier for a reason this eval is not about. */
const PASSES = "import { test } from 'node:test';\ntest('written by the stand-in', () => undefined);\n";

type Case = {
  readonly id: string;
  readonly line: string;
  /** The expansion the supervisor's ladder answers with for this line — the drive's own, scope and all. */
  readonly expansion: string;
};

const expansion = (o: { readonly files: readonly string[]; readonly outOfScope?: readonly string[]; readonly shall: string }): string =>
  JSON.stringify({ files: o.files, follow: '', out_of_scope: o.outOfScope ?? [], accept: [{ when: 'the task is done', shall: o.shall }], interfaces: [], questions: [] });

const CASES = {
  testFile: {
    id: 'e131-test-file',
    line: `add a test file for slugify in ${TEST_FILE}, covering the cases the README documents`,
    expansion: expansion({ files: [TEST_FILE], outOfScope: [`${PRODUCTION} implementation changes`], shall: `cover the documented cases in ${TEST_FILE}` }),
  },
  licence: {
    id: 'e131-licence',
    line: 'add an MIT LICENSE naming the copyright holder',
    expansion: expansion({ files: ['LICENSE'], shall: 'carry the MIT licence text in LICENSE' }),
  },
  helper: {
    id: 'e131-helper',
    line: 'add a truncate helper in src/truncate.js and wire it to the cli',
    expansion: expansion({ files: ['src/truncate.js'], shall: 'return at most max characters from src/truncate.js' }),
  },
} satisfies Readonly<Record<string, Case>>;

/** Every acceptance line of the brief — the Accept lines and the omission list, which is what the tester and the
 *  builder are both judged by (`spec.ts acceptanceOf`). Read off the brief text, as a worker reads it. */
const linesIn = (brief: string): readonly string[] => brief.split('\n').filter((l) => l.startsWith('Accept: ') || l.startsWith('Omission: '));

/** **What the stand-in writes**: the path each line names, and the production file for a line that names none.
 *  That is the whole of the caricature, and it is the drive's own behaviour — "validate it and refuse what it
 *  cannot use" names no file, so the builder put it in `slugify`. Never a path the tester guarded: a builder
 *  that edits those is rejected by the verifier, which would measure that instead of this. */
const writes = (brief: string, guarded: ReadonlySet<string>): readonly string[] => {
  const wanted = linesIn(brief).flatMap((line) => {
    const named = namedIn(line);
    return named.length === 0 ? [PRODUCTION] : named;
  });
  return [...new Set(wanted)].filter((p) => !guarded.has(p));
};

/** The bare filenames a repo root carries: `LICENSE` names its file as plainly as `README.md` names its own, and
 *  a path reader that wants a slash or a dot cannot see it (`shape.ts pathsIn` reads the other two spellings). */
const ROOT_FILE = /\b(?:LICEN[CS]E|COPYING|NOTICE|AUTHORS|CHANGELOG)\b/gu;
const namedIn = (line: string): readonly string[] => [...pathsIn(line).filter((p) => p.includes('/') || p.includes('.')), ...[...line.matchAll(ROOT_FILE)].map((m) => m[0])];

const put = (cwd: string, path: string): void => {
  mkdirSync(join(cwd, dirname(path)), { recursive: true });
  writeFileSync(join(cwd, path), isTestFile(path) ? PASSES : `// written for: ${path}\n`);
};

type Stand = { readonly b: Booted; readonly id: string; readonly briefs: readonly string[]; readonly diff: readonly string[]; readonly spec: Spec | null };

/** One line, filed and run to the end through the real compiler, the real tester leg and the real verifier, on a
 *  supervisor ladder that answers with this case's expansion. */
const drive = async (c: Case): Promise<Stand> => {
  const repo = await fixtureRepo(REPO, 'base');
  const base = headSha(repo);
  const briefs: string[] = [];
  const guarded = new Set<string>();
  const act = (o: SpawnOptions, input: string): WorkerEvent => {
    briefs.push(input);
    const tester = input.startsWith(TESTER_OPENING);
    const paths = tester ? [TEST_FILE] : writes(input, guarded);
    for (const path of paths) put(o.cwd, path);
    if (tester) for (const path of paths) guarded.add(path);
    commitAll(o.cwd, tester ? 'tests for the task' : 'the task');
    return reportWith(tester ? 'wrote the tests' : 'did what each line asked for', paths);
  };
  const rungs: readonly Rung[] = [{ name: 'plan-session:model-b', ask: (prompt) => Promise.resolve(ok(prompt.includes('diligent engineer') ? '{}' : c.expansion)) }];
  const b = await bootOnLadder({ repo, adapters: [oneActAdapter(act, undefined, 'writes')], rungs });
  const id = '1';
  await runOne(b, id, c.line);
  const row = rowOf(b, id);
  const branch = row?.branch ?? `briefy/task-${id}`;
  const diff = gitSync(repo, ['diff', '--name-only', `${base}..${branch}`]).split('\n').filter((p) => p.trim() !== '');
  return { b, id, briefs, diff, spec: parseSpec(row?.brief ?? '') };
};

const testerRan = (s: Stand): boolean => s.briefs.some((b) => b.startsWith(TESTER_OPENING));
const said = (s: Stand): string => `  size ${s.spec?.size ?? '?'} · ${String(s.spec?.omissions.length ?? 0)} omissions · tester ${testerRan(s) ? 'ran' : 'none'} · diff ${s.diff.join(', ')}`;

/** Row 1, rows 2 and 4b at once, and the gate's own sentence: **no non-test path in the diff.** */
const testFile = async (): Promise<Checks & { readonly ok: boolean }> => {
  const s = await drive(CASES.testFile);
  await s.b.stop();
  write(said(s));
  return held([
    ['nothing but test files is in the diff', s.diff.length > 0 && s.diff.every(isTestFile)],
    ['…and the file the scope put out of bounds is untouched', !s.diff.includes(PRODUCTION)],
    ['the spec carries no omission list for it', (s.spec?.omissions ?? []).length === 0],
    ['no tester was asked to write the tests of a task that is writing tests', !testerRan(s)],
    ['and the brief says so in one place, not two', s.spec?.testsFirst === false],
  ]);
};

/** Row 3, end to end: with no judge at all every line reads `large`, and `large` is what a text file may not be. */
const licence = async (): Promise<Checks & { readonly ok: boolean }> => {
  const s = await drive(CASES.licence);
  await s.b.stop();
  write(said(s));
  return held([
    ['the licence is the whole of the diff', s.diff.length > 0 && s.diff.every((p) => !isTestFile(p) && p !== PRODUCTION)],
    ['a text file is never read as large', s.spec?.size === 'trivial'],
    ['it gets no omission list', (s.spec?.omissions ?? []).length === 0],
    ['and no tester writes tests for a licence', !testerRan(s)],
  ]);
};

/** The control: the same stand, an ordinary implement line, and everything the drive's #1 was given — which is
 *  what makes the two cases above a reading of the object and not a fixture that stopped writing. */
const helper = async (): Promise<Checks & { readonly ok: boolean }> => {
  const s = await drive(CASES.helper);
  await s.b.stop();
  write(said(s));
  return held([
    ['an ordinary implement line still gets its omission list', (s.spec?.omissions ?? []).length > 0],
    ['…still gets a tester before the build', testerRan(s)],
    ['…and still lands in production, where its lines said', s.diff.some((p) => !isTestFile(p))],
  ]);
};

await runEval<Checks>({
  id: 'e131',
  casesPath: 'src/evals/sets/e131.jsonl',
  defaultLimit: 1,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks', align: 'right' }],
  footer: 'gate: a line whose object is a test file or a text file gets no template omissions, no tester and no `large`, and nothing but that file is in its diff — while an ordinary implement line on the same stand still gets all three',
  run: async () => [await caseGroup('e131', 'ask-shape', [['e131-test-file', testFile], ['e131-licence', licence], ['e131-helper', helper]])],
});
