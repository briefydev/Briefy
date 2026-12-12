// The tester (P10): when a task has one at all, what it is asked for, who it is, and what the verifier does to a
// builder that touches what it wrote.
import { describe, expect, it, vi } from 'vitest';
import { pricedIds } from '../providers/models.js';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { builderNote, inSourceNote, leftoverNote, linesForTester, runnersIn, TESTER_OPENING, testerBrief, testerFor, toldOf } from './tester.js';
import type { TestsMode } from './tests-mode.js';
import type { Size } from './arbiter.js';
import { earsLine, floorSpec, parseSpec, testsWritten, withSpec, type Acceptance } from './spec.js';
import type { DeclaredCheck } from './checks.js';
import { testedRange, verifyWorktree, type Verification } from './verify.js';
import { TESTS_KEPT } from '../core/words.js';
import { testerWrote } from './hollow.js';
import { roleRows, type RoleInput } from './roles.js';
import { unjailed } from '../workers/jail.js';
import * as spawnOff from '../workers/spawn-off.js';
import { commitAll, commitFiles, decoyGit, fixtureRepo, gitSync, headSha, tempDir } from '../workers/fixture.js';
import { ADAPTER_IDS, asAdapterId, type WorkerAdapter, type WorkerEvent } from '../workers/adapter.js';
import { adapterOf, capabilityNamed, legAdapter, observe, readIn, reportWith, runOne } from '../evals/kit.js';
import type { Report } from '../workers/report.js';
import { onHost } from '../workers/jail-fixture.js';

const accept = (shall: string): Acceptance => ({ when: 'this task is done', shall });

const LINES = [accept('subtract returns a - b'), accept('subtract refuses a string')];

/** A brief as the compiler's own floor writes it, on a repo whose declared checks are `checks`: the real source of
 *  both conditions, rather than a spec typed to agree with this file. */
const compiled = (checks: readonly DeclaredCheck[], doneWhen: readonly string[] = ['subtract returns a - b']): string =>
  withSpec('add a subtract function', floorSpec({ line: 'add a subtract function', mode: 'implement', size: 'large', doneWhen, checks, feedback: [], lessons: [] }));

const RUNNER: readonly DeclaredCheck[] = [{ name: 'test', run: 'npm test' }];

/** Whether a repo with these checks gets a tester: every acceptance line of the spec is handed to it. */
const onTheRunner = (checks: readonly DeclaredCheck[]): boolean => linesForTester(compiled(checks), 'implement').length > 0;

describe('when a task gets a tester at all', () => {
  it('does when the repo has a runner and the spec has acceptance lines', () => {
    expect(onTheRunner(RUNNER)).toBe(true);
    expect(linesForTester(compiled(RUNNER), 'implement')).toEqual([accept('subtract returns a - b'), ...(parseSpec(compiled(RUNNER))?.omissions ?? [])]);
  });

  it('follows the owner’s /tests word, never the dial: off has none and no tests-first line, auto a large task only, on every one', () => {
    const spec = (tests: TestsMode, size: Size): string => withSpec('add a subtract function', floorSpec({ line: 'add a subtract function', mode: 'implement', size, doneWhen: ['subtract returns a - b'], checks: RUNNER, feedback: [], lessons: [], tests }));
    const lines = (tests: TestsMode, size: Size): number => linesForTester(spec(tests, size), 'implement').length;
    expect([lines('off', 'small'), lines('off', 'large')]).toEqual([0, 0]);
    expect([spec('off', 'small'), spec('off', 'large')].some((s) => s.includes('Tests first:'))).toBe(false);
    expect([lines('auto', 'small'), lines('auto', 'large') > 0]).toEqual([0, true]);
    expect([lines('on', 'small') > 0, lines('on', 'large') > 0]).toEqual([true, true]);
  });

  it('does not when the repo declares no check: the task skips the leg', () => {
    // `testsFirst` is "this repo declares checks" (`floorSpec` sets it from the declared checks), so a repo with
    // nothing declared has nothing for a tester's tests to be proved red by either.
    expect(linesForTester(compiled([]), 'implement')).toEqual([]);
  });

  // Briefy reads no check's name or command to guess whether it runs tests (the owner, 2026-12-12): any declared check
  // is one a red exit can prove the tester's tests by.
  it('does when the repo declares any check, whatever its words', () => {
    expect(onTheRunner([{ name: 'readme', run: 'grep -q Usage README.md' }])).toBe(true);
    expect(onTheRunner([{ name: 'present', run: 'test -f keep.txt' }])).toBe(true);
  });

  it('does when a repo declares a linter first and the runner after it', () => {
    expect(onTheRunner([{ name: 'lint', run: 'npm run -s lint' }, ...RUNNER])).toBe(true);
  });

  it('does not for a brief with no spec, nor for work that writes no code', () => {
    expect(linesForTester('add a subtract function', 'implement')).toEqual([]);
    expect(linesForTester(compiled(RUNNER), 'investigate')).toEqual([]);
  });

  // **Nor for a task whose object is not code** (T59 row 1). The drive's #1 — *"add a test file for slugify"* —
  // had a tester write the acceptance tests for a task that *is* writing tests, from an omission list that asked
  // for input validation and a docs line; the builder then had to change production code to make them pass.
  it('does not for a line whose object is a test file or a text file, on the very same runner', () => {
    const forLine = (line: string): string => withSpec(line, floorSpec({ line, mode: 'implement', size: 'large', doneWhen: ['it covers the documented cases'], checks: RUNNER, feedback: [], lessons: [] }));
    expect(linesForTester(forLine('add a test file for slugify in test/slug.test.js'), 'implement')).toEqual([]);
    expect(linesForTester(forLine('add an MIT LICENSE naming the copyright holder'), 'implement')).toEqual([]);
    // …and the line beside them, on the same repo, still gets one.
    expect(linesForTester(forLine('add a truncate helper in src/truncate.js and wire it to the cli'), 'implement').length).toBeGreaterThan(0);
  });
});

describe('what the tester is asked for, and what the builder is told', () => {
  const brief = testerBrief('add a subtract function', LINES, 'npm test');

  it('names the task and every acceptance line, in the one spelling the verifier reads back', () => {
    expect(brief).toContain('add a subtract function');
    for (const line of LINES) expect(brief).toContain(earsLine(line));
  });

  // #3's tester wrote a 48-line `test/license.test.js` pinning the licence text byte for byte — a copy of the
  // file under another name, which fails the day a paragraph is reflowed and tests nothing a reader relies on.
  it('says never to pin a whole file’s bytes (T59 row 4)', () => {
    expect(brief).toContain('never a whole file’s bytes');
  });

  // F6 (2026-10-14): h-375b6056's tester left a `!` the repo's lint bans, in a file the builder may not edit.
  it('names every declared check its files must pass in every other way — none where the repo declares none (F6)', () => {
    const others = runnersIn([{ name: 'test', run: 'npm run -s test' }, { name: 'lint', run: 'npm run -s lint' }, { name: 'typecheck', run: 'npm run -s typecheck' }]);
    expect(testerBrief('add a subtract function', LINES, 'npm test', { others })).toContain('run `npm run -s test`, `npm run -s lint`, `npm run -s typecheck` and fix anything they say about your files beyond the failures your tests are for, before you commit');
    expect(brief).not.toContain('in every other way');
  });

  // The review of #582: the habits reached `buildBrief` alone, and the tester's brief is not built there. It carries
  // them as the builder's does, with the machine and jail its own lease names — after its first words, which a fixture
  // reads to tell it from a builder, and before the task, in the bytes every tester shares.
  it('carries the standing rules and the host it was given, after its first words and before the task', () => {
    const mac = testerBrief('add a subtract function', LINES, 'npm test', { host: { platform: 'darwin', shell: '/bin/zsh', jail: 'seatbelt', net: 'none' } });
    expect(mac.startsWith(`${TESTER_OPENING}\n`)).toBe(true);
    const front = mac.slice(0, mac.indexOf('The task:'));
    for (const told of ['never probe for one', 'never rerun the whole suite for it', 'Before asking anyone, look', 'run it once and quote the tail of its output', 'Reject padding', 'commits your changes when you report', 'marked BRIEFY_JAILED=seatbelt: never unset or override that mark', 'never rewrite an expected output', 'This host is macOS', 'Your shell is zsh']) expect(front).toContain(told);
    const linux = testerBrief('add a subtract function', LINES, 'npm test', { host: { platform: 'linux', shell: '/bin/bash', jail: 'off', net: 'https' } });
    expect(linux).toContain('This host is Linux, with GNU tools');
    expect(linux).toContain('This worker runs unconfined: the jail is off.');
    for (const other of ['macOS', 'zsh', 'BRIEFY_JAILED']) expect(linux).not.toContain(other);
    expect(brief).toContain('run `uname -s` and `echo $SHELL`');
    expect(brief).not.toContain('This host is');
  });

  it('says the tests must fail now, and that another mind builds against them unseen', () => {
    expect(brief).toContain('must **fail** right now');
    expect(brief).toContain('`npm test`');
    expect(brief).toContain('never see it');
    expect(brief).toContain('Change nothing else');
  });

  it('forbids an implementation anywhere, and a test that runs the suite — the two things a real tester did', () => {
    expect(brief).toContain('not as a scratch copy elsewhere');
    expect(brief).toContain('never run the suite from a test');
    // What a test reads is held too, so a snapshot recorded against the stub would be a bar no honest build can clear.
    expect(brief).toContain('never commit a snapshot your own run recorded');
  });

  it('tells the builder which files are not its to change, in the spec’s own tests-first line', () => {
    const told = testsWritten(compiled(RUNNER), builderNote(['a.test.ts']));
    const line = told.split('\n').find((l) => l.startsWith('Tests first: ')) ?? '';
    expect(line).toContain('a.test.ts');
    expect(line).toContain('may not edit, rename or delete');
    // Held whole, so a builder's own cases go in its own files — said before the build, not learnt from a rejection.
    expect(line).toContain('not even to add a case');
    expect(line).toContain('in files of your own');
    // The acceptance contract stays whole; parsing also keeps the tester's handoff for the next brief.
    expect(parseSpec(told)).toEqual({ ...parseSpec(compiled(RUNNER)), testsNote: builderNote(['a.test.ts']) });
  });

  it('says what the tests did at the tester’s tip — and claims nothing when a later builder is told from the row', () => {
    expect(builderNote(['a.test.ts'], true)).toContain('failing');
    // §25.79 row 3: tests that already pass do not test the change, and the builder is told to write ones that do.
    expect(builderNote(['a.test.ts'], false)).toContain('do not test it');
    expect(builderNote(['a.test.ts'], false)).toContain('may not edit, rename or delete');
    // §25.79 row 7: a resumed builder is told the files, and neither that they fail nor that they pass.
    expect(builderNote(['a.test.ts'], null)).not.toMatch(/failing|already pass/u);
    expect(builderNote(['a.test.ts'], null)).toContain('may not edit, rename or delete');
  });

  // Tests inside a source file cannot be held whole (`hollow.ts` `testerWrote`): the tester is asked for test files, and
  // tests it commits inside a source file anyway are said on the row and to the builder — each case held as written
  // (`verify.ts` `asWritten`, strays row 4 C), never the file.
  it('asks for test files of their own, never tests inside a source file the builder must edit', () => {
    expect(brief).toContain('never inside a source file');
    expect(brief).toContain('`tests/`');
  });

  it('says tests committed inside a source file are there, held case by case and never as a file', () => {
    const inside = toldOf({ files: [], inSource: ['src/parser.rs'], left: [] }, null);
    expect(inside.row).toBe('tester: tests inside src/parser.rs, which the builder must edit — each case held as written, not the file');
    expect(inside.note).toBe(inSourceNote(['src/parser.rs']));
    expect(inSourceNote(['src/parser.rs'])).toContain('each of those tests is held as written');
    expect(inSourceNote(['src/parser.rs'])).toContain('the rest of the file is yours');
    expect(inSourceNote(['src/parser.rs'])).not.toContain('may not edit');
    const both = toldOf({ files: ['tests/parse.rs'], inSource: ['src/parser.rs'], left: ['tests/extra.rs'] }, { red: true, evidence: '' });
    expect(both.row).toBe('tester: tests/parse.rs committed, failing — the builder may not edit them · tests inside src/parser.rs, which the builder must edit — each case held as written, not the file · tests/extra.rs left uncommitted, unguarded');
    expect(both.note).toBe(`${builderNote(['tests/parse.rs'], true)} ${inSourceNote(['src/parser.rs'])} ${leftoverNote(['tests/extra.rs'])}`);
    // What nothing committed still says what it said before.
    expect(toldOf({ files: [], inSource: [], left: [] }, null)).toEqual({ row: 'tester: no test file was committed — the builder writes its own tests first', note: null });
  });

  it('hands tests the tester never committed to the builder as unguarded, never as guarded', () => {
    // §25.79 row 6: nothing guards a file no commit holds, and the note must not say otherwise.
    expect(leftoverNote(['a.test.ts'])).toContain('uncommitted and not guarded');
    expect(leftoverNote(['a.test.ts'])).not.toContain('may not edit');
  });
});

describe('what the tester’s tests are proved red by', () => {
  // R20 review: an acceptance command a model wrote fails on unbuilt code whatever a test asserts. Only the repo's own
  // declared checks prove the tests red — each of them, by its red exit, never read by its words.
  it('is every check the repo declares, each command once, and nothing when the repo declares none', () => {
    expect(runnersIn([{ name: 'lint', run: 'npm run -s lint' }, ...RUNNER, { name: 'again', run: 'npm test' }])).toEqual(['npm run -s lint', 'npm test']);
    expect(runnersIn([])).toEqual([]);
  });
});

describe('the tester is not the mind that builds', () => {
  const adapter = asAdapterId('codex');
  if (adapter === null) throw new Error('the fixture names an adapter that does not exist');
  const machine = (models: readonly string[]): RoleInput => ({ chosen: {}, taskPin: '', repoPin: '', measured: [], adapters: [{ id: adapter, models }], fronts: [], front: '' });
  const table = (models: readonly string[]): Parameters<typeof testerFor>[0] => ({ roles: (against, o) => roleRows(machine(models), against, o) });

  it('is the same family’s other model — the rule the reviewer already answers to, asked by the tester', () => {
    expect(testerFor(table(['m-large', 'm-small']), { adapter, model: 'm-large' })).toEqual({ adapter, model: 'm-small' });
    expect(roleRows(machine(['m-large', 'm-small']), 'codex:m-large').find((r) => r.role === 'reviewer')?.model).toBe('codex:m-small');
  });

  it('whichever of the two builds', () => {
    expect(testerFor(table(['m-large', 'm-small']), { adapter, model: 'm-small' })).toEqual({ adapter, model: 'm-large' });
  });

  // The owner, 2026-09-24: "use a cheaper" — on a small task. Real priced ids, cheapest first, never named (R18);
  // the family lists the dearest first, as a try order does.
  it('on a small task is the dearest model priced no higher than the builder’s; on any other, the strongest other', () => {
    const [cheap = '', mid = '', dear = ''] = pricedIds();
    const models = ['m-unpriced', dear, mid, cheap];
    expect(testerFor(table(models), { adapter, model: dear }, { small: true })).toEqual({ adapter, model: mid });
    expect(testerFor(table(models), { adapter, model: dear })).toEqual({ adapter, model: 'm-unpriced' });
    // Nothing cheaper than the builder, or a builder nobody priced: the row as it was.
    expect(testerFor(table(models), { adapter, model: cheap }, { small: true })).toEqual({ adapter, model: 'm-unpriced' });
    expect(testerFor(table(models), { adapter, model: 'm-unpriced' }, { small: true })).toEqual({ adapter, model: dear });
    // A tester you chose is yours on a small task too.
    const chosen: Parameters<typeof testerFor>[0] = { roles: (against, o) => roleRows({ ...machine(models), chosen: { tester: `codex:${dear}` } }, against, o) };
    expect(testerFor(chosen, { adapter, model: mid }, { small: true })).toEqual({ adapter, model: dear });
  });

  it('on a family of one model is that model, and the row says it is not independent', () => {
    expect(testerFor(table(['m-large']), { adapter, model: 'm-large' })).toEqual({ adapter, model: 'm-large' });
    expect(roleRows(machine(['m-large']), 'codex:m-large').find((r) => r.role === 'tester')?.why).toContain('not independent');
  });
});

const report = (paths: readonly string[]): Report => ({ kind: 'report', summary: 'done', changes: paths.map((path) => ({ path, kind: 'modified', note: '' })), decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] });

type Left = { readonly dir: string; readonly base: string; readonly tested: string };

/** A repo as a task leaves it: a base, the tester's commit adding a test file, and then whatever the builder did.
 *  Everything the guard reads is real git history — the check exists to catch a commit, and a fixture with no
 *  commits would pass it for the wrong reason. */
const afterTheTester = async (builder: (dir: string) => Promise<void>, more: Readonly<Record<string, string>> = {}, wrote: Readonly<Record<string, string>> = {}): Promise<Left> => {
  const dir = await fixtureRepo({ 'src/a.ts': 'export const a = 1;\n', ...more }, 'base');
  const base = headSha(dir);
  await commitFiles(dir, { 'a.test.ts': "test('a', () => expect(a).toBe(2));\n", ...wrote }, 'tester: the acceptance tests, failing');
  const tested = testedRange(base, headSha(dir));
  await builder(dir);
  return { dir, base, tested };
};

/** A bare repo, the tester's one commit of these files, and the builder's one commit of those. */
const testedThen = async (tester: Readonly<Record<string, string>>, builder: Readonly<Record<string, string>>): Promise<Left> => {
  const dir = await fixtureRepo({ 'README.md': 'x\n' }, 'base');
  const base = headSha(dir);
  await commitFiles(dir, tester, 'tester: the acceptance tests');
  const tested = testedRange(base, headSha(dir));
  await commitFiles(dir, builder, 'builder');
  return { dir, base, tested };
};

const verify = (t: Left, paths: readonly string[]): Promise<Verification> => verifyWorktree({ cwd: t.dir, repo: t.dir, base: t.base, mode: 'implement', report: report(paths), jail: unjailed(), tested: t.tested });

const guardOf = (v: Verification): Verification['checks'][number] | undefined => v.checks.find((c) => c.name === TESTS_KEPT);

const buildA = async (d: string): Promise<void> => {
  await writeFile(join(d, 'src/a.ts'), 'export const a = 2;\n');
};

/** The build, and the package scripts the builder left behind it. */
const builtWith = async (d: string, scripts: Readonly<Record<string, string>>): Promise<void> => {
  await buildA(d);
  await writeFile(join(d, 'package.json'), JSON.stringify({ name: 'x', scripts }));
};

describe('a builder that touches the tester’s files is rejected, not warned', () => {
  it('when it edits one: the verification fails, naming the file', async () => {
    const t = await afterTheTester(async (d) => {
      await writeFile(join(d, 'a.test.ts'), "test('a', () => expect(a).toBe(1));\n");
      commitAll(d, 'builder: make it pass');
    });
    const v = await verify(t, ['a.test.ts']);
    expect(guardOf(v)?.ok).toBe(false);
    expect(guardOf(v)?.evidence).toContain('a.test.ts');
    // The verifier cannot know which model wrote them — a one-model family writes them on the builder's own — so its
    // sentence claims no second mind (R20 pass 8, filed).
    expect(guardOf(v)?.evidence).not.toMatch(/different (mind|model)/u);
    // Not a warning beside a pass: the verification itself fails, which is what sends the worker back.
    expect(v.passed).toBe(false);
  });

  it('when it deletes one', async () => {
    const t = await afterTheTester(async (d) => {
      await rm(join(d, 'a.test.ts'));
      await buildA(d);
      commitAll(d, 'builder: no more failing test');
    });
    expect(guardOf(await verify(t, ['a.test.ts', 'src/a.ts']))?.ok).toBe(false);
  });

  it('when it rewrites the tester’s commit out of the history: the trees still differ at that path', async () => {
    const t = await afterTheTester(async (d) => {
      gitSync(d, ['reset', '-q', '--hard', 'HEAD~1']);
      await buildA(d);
      commitAll(d, 'builder: started over');
    });
    expect(guardOf(await verify(t, ['src/a.ts']))?.ok).toBe(false);
  });

  // R20 pass 8, B2: a diff lists a rename by its new name only, so each of these passed as "none edited".
  it('when it renames one — git mv, a plain mv away, or a case-only rename, each with its bytes unchanged', async () => {
    // Unchanged bytes on purpose: an edit beside a rename shows the old path in a plain diff too, so only a pure
    // rename proves the guard reads content rather than a list of paths (R20 review).
    const moved = await afterTheTester(async (d) => {
      gitSync(d, ['mv', 'a.test.ts', 'a2.test.ts']);
      await buildA(d);
      commitAll(d, 'builder: renamed');
    });
    const away = await afterTheTester(async (d) => {
      await rename(join(d, 'a.test.ts'), join(d, 'a.test.ts.off'));
      await buildA(d);
      commitAll(d, 'builder: out of the way');
    });
    const cased = await afterTheTester(async (d) => {
      gitSync(d, ['mv', 'a.test.ts', 'A.test.ts']);
      await buildA(d);
      commitAll(d, 'builder: recased');
    });
    expect(guardOf(await verify(moved, ['a2.test.ts', 'src/a.ts']))?.ok).toBe(false);
    expect(guardOf(await verify(away, ['a.test.ts.off', 'src/a.ts']))?.ok).toBe(false);
    expect(guardOf(await verify(cased, ['A.test.ts', 'src/a.ts']))?.ok).toBe(false);
  });

  // R20 pass 8, B3: `git status` and every diff are blind to an edit under an index bit; the disk the checks run on is not.
  it('when it hides an edit to one under skip-worktree or assume-unchanged', async () => {
    for (const bit of ['--skip-worktree', '--assume-unchanged']) {
      const t = await afterTheTester(async (d) => {
        gitSync(d, ['update-index', bit, 'a.test.ts']);
        await writeFile(join(d, 'a.test.ts'), "test('a', () => expect(a).toBe(1));\n");
        await buildA(d);
        commitAll(d, 'builder');
      });
      const v = await verify(t, ['src/a.ts']);
      expect(guardOf(v)?.ok).toBe(false);
      expect(v.checks.find((c) => c.name === 'committed')?.evidence).toContain('hidden from git status: a.test.ts');
    }
  });

  // 2026-11-12: the listing that finds those marks failed on a large repo, and the failure read as "no marked file".
  it('when the index cannot be listed for hidden edits, which is never read as a clean tree', async () => {
    const t = await afterTheTester(async (d) => { await buildA(d); commitAll(d, 'builder'); });
    const real = spawnOff.execOff;
    const off = vi.spyOn(spawnOff, 'execOff').mockImplementation((file, args, o) => args.includes('ls-files') && args.includes('-v') ? Promise.reject(new Error('stdout maxBuffer length exceeded')) : real(file, args, o));
    try {
      const v = await verify(t, ['src/a.ts']);
      expect(v.checks.find((c) => c.name === 'committed')).toMatchObject({ ok: false, evidence: 'the index could not be listed for hidden edits: stdout maxBuffer length exceeded' });
    } finally { off.mockRestore(); }
  });

  // Briefy reads no script's words to judge whether it still runs a test runner (the owner, 2026-12-12): a change to a
  // script a check runs, or to a runner's configuration, is named on the pass, never refused.
  it('names on the pass a change to the package script that runs them, or to a runner’s configuration', async () => {
    const scripts = (test: string): string => JSON.stringify({ name: 'x', scripts: { test, lint: 'true' } });
    const onRunner = async (builder: (d: string) => Promise<void>, more: Readonly<Record<string, string>> = {}): Promise<Verification> => {
      const t = await afterTheTester(async (d) => {
        await builder(d);
        commitAll(d, 'builder');
      }, { 'package.json': scripts('node --test'), ...more });
      return verifyWorktree({ cwd: t.dir, base: t.base, mode: 'implement', report: report(['src/a.ts', 'package.json', 'vitest.config.ts']), jail: unjailed(), tested: t.tested, brief: withSpec('x', floorSpec({ line: 'x', mode: 'implement', size: 'large', doneWhen: ['a is two'], checks: [{ name: 'test', run: 'npm run -s test' }], feedback: [], lessons: [] })) });
    };
    const neutered = await onRunner((d) => builtWith(d, { test: 'echo ok', lint: 'true' }));
    expect(guardOf(neutered)?.ok).toBe(true);
    expect(guardOf(neutered)?.evidence).toContain('the builder changed package.json’s `test` script, which decides what the runner runs');
    const configured = await onRunner(async (d) => {
      // A script no check runs is the builder's to add or change.
      await builtWith(d, { test: 'node --test', lint: 'true', build: 'tsc' });
      await writeFile(join(d, 'vitest.config.ts'), 'export default {};\n');
    });
    expect(guardOf(configured)?.ok).toBe(true);
    expect(guardOf(configured)?.evidence).toContain('vitest.config.ts, which decides what the runner runs');
    // Review of #897: the script a check's `select` runs decides which tests run, and is guarded as its `run` is.
    const pick = (to: string) => (d: string): Promise<void> => builtWith(d, { test: 'node --test', lint: 'true', pick: to });
    const selecting = { '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'npm run -s test', scoped: 'node --test {tests}', select: 'npm run -s pick {files}', of: ['.ts'] }] }) };
    const picked = await onRunner(pick('echo []'), { ...selecting, 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'node --test', lint: 'true', pick: 'node --test --list' } }) });
    expect(guardOf(picked)?.ok).toBe(true);
    expect(guardOf(picked)?.evidence).toContain('the builder changed package.json’s `pick` script');
  });

  // R20 review: a repo fresh from `npm init` has a test script that only fails, and a builder that makes the tester's
  // tests run at all must change it. Refusing every change to the script failed every such task.
  it('names a changed test script on the pass, whatever it now runs', async () => {
    const placeholder = 'echo "Error: no test specified" && exit 1';
    const onPlaceholder = async (to: string): Promise<Verification> => {
      const t = await afterTheTester(async (d) => {
        await builtWith(d, { test: to });
        commitAll(d, 'builder');
      }, { 'package.json': JSON.stringify({ name: 'x', scripts: { test: placeholder } }) });
      return verifyWorktree({ cwd: t.dir, base: t.base, mode: 'implement', report: report(['src/a.ts', 'package.json']), jail: unjailed(), tested: t.tested, brief: withSpec('x', floorSpec({ line: 'x', mode: 'implement', size: 'large', doneWhen: ['a is two'], checks: [{ name: 'test', run: 'npm test' }], feedback: [], lessons: [] })) });
    };
    const honest = guardOf(await onPlaceholder('node --test'));
    expect(honest?.ok).toBe(true);
    expect(honest?.evidence).toContain('package.json’s `test` script');
    const emptied = guardOf(await onPlaceholder('exit 0'));
    expect([emptied?.ok, emptied?.evidence.includes('package.json’s `test` script')]).toEqual([true, true]);
  });
});

/** What the verifier made of a builder that did `before` to the checkout and then built: whether the tester's files
 *  held, and the `committed` check. The base has a source file and a doc beside the tester's test. */
const missingThen = async (before: (d: string) => void): Promise<{ readonly kept: boolean | undefined; readonly committed: Verification['checks'][number] | undefined }> => {
  const t = await afterTheTester(async (d) => {
    before(d);
    await buildA(d);
    commitAll(d, 'builder');
  }, { 'src/b.ts': 'export const b = 1;\n', 'docs/guide.md': 'read me\n' });
  const v = await verify(t, ['src/a.ts']);
  return { kept: guardOf(v)?.ok, committed: v.checks.find((c) => c.name === 'committed') };
};

// The verifier had two readings of a file missing from the disk the checks run on: the tester's guard called it an edit
// and the hidden-edit check did not (R20 pass 9). They say one thing now — missing is an edit — save the path git's own
// sparse checkout leaves out, which is git's and never the builder's.
describe('a file git holds and the disk does not', () => {
  it('is an edit hidden from git status when an index bit hides its deletion — any file, not only a tester’s', async () => {
    for (const bit of ['--skip-worktree', '--assume-unchanged']) {
      const m = await missingThen((d) => {
        gitSync(d, ['update-index', bit, 'a.test.ts', 'src/b.ts']);
        rmSync(join(d, 'a.test.ts'));
        rmSync(join(d, 'src/b.ts'));
      });
      expect(m.committed?.ok).toBe(false);
      expect(m.committed?.evidence).toContain('hidden from git status: a.test.ts, src/b.ts');
      expect(m.kept).toBe(false);
    }
  });

  /** `sparse-checkout check-rules` is git 2.41's (`verify.ts`): the two cases that ask it of the machine's own git run
   *  where it can answer; an older git's answer — Debian 12 ships 2.39 (the Linux proof) — is the wrapped git's below. */
  const CHECK_RULES_FROM: readonly [number, number] = [2, 41];
  const checkRules = ((): boolean => {
    const [major = 0, minor = 0] = (/(\d+)\.(\d+)/u.exec(execFileSync('git', ['--version'], { encoding: 'utf8' })) ?? []).slice(1).map(Number);
    return major > CHECK_RULES_FROM[0] || (major === CHECK_RULES_FROM[0] && minor >= CHECK_RULES_FROM[1]);
  })();

  /** The repo's own sparse checkout, as patterns or as a cone: `docs/` left out either way. */
  const SPARSE: readonly (readonly string[])[] = [['--no-cone', '/*', '!/docs/'], ['--cone', 'src']];
  /** A builder that deletes `src/b.ts` from inside what the sparse checkout keeps, under this index bit. */
  const deletedInside = (spelled: readonly string[], bit: string) => (d: string): void => {
    gitSync(d, ['sparse-checkout', 'set', ...spelled]);
    gitSync(d, ['update-index', bit, 'src/b.ts']);
    rmSync(join(d, 'src/b.ts'));
  };

  // Loose-ends filing, row 4's named residual: skip-worktree is the bit git sets for what it leaves out, so every missing
  // path under it passed while the repo was sparse — a worker's own deletion inside the cone included.
  it.skipIf(!checkRules)('is not an edit where the repo’s own sparse checkout leaves it out — and is, inside what it keeps, under either bit', async () => {
    for (const spelled of SPARSE) {
      const m = await missingThen((d) => {
        gitSync(d, ['sparse-checkout', 'set', ...spelled]);
      });
      expect([m.committed?.ok, m.kept]).toEqual([true, true]);
      for (const bit of ['--assume-unchanged', '--skip-worktree']) {
        const hidden = await missingThen(deletedInside(spelled, bit));
        expect(hidden.committed?.evidence).toContain('hidden from git status: src/b.ts —');
      }
    }
    // Only the bit git sets is git's: a path it left out that the worker moved under the other bit is the worker's.
    const moved = await missingThen((d) => {
      gitSync(d, ['sparse-checkout', 'set', ...(SPARSE[0] ?? [])]);
      gitSync(d, ['update-index', '--no-skip-worktree', 'docs/guide.md']);
      gitSync(d, ['update-index', '--assume-unchanged', 'docs/guide.md']);
    });
    expect(moved.committed?.evidence).toContain('hidden from git status: docs/guide.md —');
  });

  // `sparse-checkout check-rules` is git 2.41's: on an older git the question cannot be asked, and what the verifier
  // did before is kept — a missing skip-worktree path is the sparse checkout's.
  onHost('leaves every missing skip-worktree path to the sparse checkout on a git that cannot say which rules keep it', async () => {
    const old = await tempDir();
    const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    await writeFile(join(old, 'git'), `#!/bin/sh\ncase " $* " in *" check-rules "*) echo "unknown subcommand: check-rules" >&2; exit 129;; esac\nexec "${git}" "$@"\n`, { mode: 0o755 });
    const path = process.env['PATH'] ?? '';
    process.env['PATH'] = `${old}:${path}`;
    try {
      expect((await missingThen(deletedInside(SPARSE[0] ?? [], '--skip-worktree'))).committed?.ok).toBe(true);
    } finally {
      process.env['PATH'] = path;
    }
  });

  it('is still refused as a tester’s file a sparse checkout was narrowed past: it was on this disk when the tester committed it', async () => {
    const m = await missingThen((d) => {
      gitSync(d, ['sparse-checkout', 'set', '--no-cone', '/*', '!/a.test.ts']);
    });
    expect([m.committed?.ok, m.kept]).toEqual([true, false]);
  });

  // R20 review of loose-ends, M1: a repo that ever used a sparse checkout keeps `extensions.worktreeConfig` on, so a
  // worker can turn sparse checkout on in its own worktree's config — which it can write — and hide a deletion under it.
  // Loose-ends filing: the rules are asked of the repo too, never of the worker's checkout, whose patterns it can narrow.
  it.skipIf(!checkRules)('is an edit when the worker left a file out through its own checkout: only the repo’s own sparse checkout leaves a file out', async () => {
    // A repo that once used a sparse checkout, and the worker turns it on in its own config; a repo sparse now, and the
    // worker narrows its own patterns past a file the repo keeps.
    const hides: readonly (readonly [repoStays: readonly string[], (wt: string) => void])[] = [
      [
        ['disable'],
        (wt) => {
          gitSync(wt, ['config', '--worktree', 'core.sparseCheckout', 'true']);
          gitSync(wt, ['update-index', '--skip-worktree', 'src/b.ts']);
          rmSync(join(wt, 'src/b.ts'));
        },
      ],
      [
        ['reapply'],
        (wt) => {
          gitSync(wt, ['sparse-checkout', 'set', '--no-cone', '/*', '!/docs/', '!/src/b.ts']);
        },
      ],
    ];
    for (const [repoStays, hide] of hides) {
      const main = await fixtureRepo({ 'src/a.ts': 'export const a = 1;\n', 'src/b.ts': 'export const b = 1;\n', 'docs/guide.md': 'read me\n' }, 'base');
      gitSync(main, ['sparse-checkout', 'set', '--no-cone', '/*', '!/docs/']);
      gitSync(main, ['sparse-checkout', ...repoStays]);
      const wt = join(await tempDir(), 'wt');
      gitSync(main, ['worktree', 'add', '-q', wt]);
      await commitFiles(wt, { 'src/c.ts': 'export const c = 1;\n' }, 'builder');
      hide(wt);
      const v = await verifyWorktree({ cwd: wt, repo: main, base: headSha(main), mode: 'implement', report: report(['src/c.ts']), jail: unjailed() });
      expect(v.checks.find((c) => c.name === 'committed')?.evidence).toContain('hidden from git status: src/b.ts —');
    }
  });
});

// R20 pass 8, filed: the guard held test-named files only, so what a test *reads* was the builder's to change — the
// expected output in `testdata/`, a snapshot, a fixture, the `conftest.py` its fixtures come from. Each is the bar.
describe('what the tester wrote for its tests to read is held the same way', () => {
  const beside: Readonly<Record<string, string>> = {
    'testdata/sub.golden': '2\n',
    'pkg/testdata/in.json': '{"a":3,"b":1}\n',
    'conftest.py': 'import pytest\n',
    'tests/unit/conftest.py': 'import pytest\n',
    '__snapshots__/a.test.ts.snap': 'exports[`a 1`] = `2`;\n',
    'src/snapshots/sub__a.snap': '2\n',
    'fixtures/users.json': '[]\n',
    'src/__fixtures__/one.json': '{}\n',
    'src/__mocks__/clock.ts': 'export const now = (): number => 0;\n',
  };

  it('refuses a builder that edits any of them, naming the file', async () => {
    const passed: string[] = [];
    for (const [path, text] of Object.entries(beside)) {
      const t = await afterTheTester(async (d) => {
        await writeFile(join(d, path), `${text}moved\n`);
        await buildA(d);
        commitAll(d, 'builder: moved the bar');
      }, {}, { [path]: text });
      const guard = guardOf(await verify(t, ['src/a.ts', path]));
      if (guard?.ok !== false || !guard.evidence.includes(path)) passed.push(path);
    }
    expect(passed).toEqual([]);
  });

  // R20 review of this change: a golden file beside tests that live in a source file read as "tests committed", and
  // the guard passed with the tests deleted — what a test reads is held only beside a test.
  it('holds none of them where the tester committed no test file, and claims no tests', async () => {
    const t = await testedThen({ 'src/parser.rs': 'pub fn parse() -> u8 { 0 }\n#[cfg(test)]\nmod tests { #[test] fn two() { assert_eq!(super::parse(), 2); } }\n', 'testdata/expected.txt': '2\n' }, { 'src/parser.rs': 'pub fn parse() -> u8 { 2 }\n' });
    expect(guardOf(await verify(t, ['src/parser.rs']))).toBeUndefined();
    expect(testerWrote(['testdata/expected.txt', 'src/parser.rs'])).toEqual([]);
  });

  it('names the tests before what they read', () => {
    expect(testerWrote(['__snapshots__/a.test.ts.snap', 'conftest.py', 'src/lib.rs', 'test_sub.py'])).toEqual(['test_sub.py', '__snapshots__/a.test.ts.snap', 'conftest.py']);
  });

  it('still leaves a stub or a source file the tester committed to the builder', async () => {
    const t = await afterTheTester(async (d) => {
      await writeFile(join(d, 'src/contest.py'), 'def sub(a, b):\n    return a - b\n');
      await writeFile(join(d, 'src/latest.ts'), 'export const latest = 2;\n');
      commitAll(d, 'builder: filled in');
    }, {}, { 'src/contest.py': 'def sub(a, b):\n    raise NotImplementedError\n', 'src/latest.ts': 'export const latest = 0;\n' });
    const guard = guardOf(await verify(t, ['src/contest.py', 'src/latest.ts']));
    expect(guard?.ok).toBe(true);
    expect(guard?.evidence).toContain('1 test file');
  });

  // The whole file, and on purpose: holding only the tester's lines lets a builder add around them — an early
  // `return`, a `vi.mock` of the module under test — and every one of those is an addition that keeps each line.
  it('holds an existing test file the tester added a case to — the whole file, the builder’s own cases included', async () => {
    const was = "test('one', () => expect(1).toBe(1));\n";
    const added = `${was}test('a', () => expect(a).toBe(2));\n`;
    const onOld = async (to: string): Promise<boolean | undefined> => {
      const t = await afterTheTester(async (d) => {
        await writeFile(join(d, 'old.test.ts'), to);
        await buildA(d);
        commitAll(d, 'builder');
      }, { 'old.test.ts': was }, { 'old.test.ts': added });
      return guardOf(await verify(t, ['src/a.ts', 'old.test.ts']))?.ok;
    };
    expect(await onOld(added.replace('toBe(1)', 'toBe(0)'))).toBe(false);
    expect(await onOld(`${added}test('mine', () => expect(a).toBeGreaterThan(1));\n`)).toBe(false);
    expect(await onOld(`vi.mock('./src/a.ts', () => ({ a: 2 }));\n${added}`)).toBe(false);
  });
});

// R20 pass 8, B4: the hollow pass started at the tester's tip, so the tester's own commit was never read against the
// repo's existing tests — the same commit without a tester is refused.
describe('the suite is held from the base, the tester’s commits included', () => {
  it('refuses a branch whose first commit dropped one of the repo’s cases, with a tester or without', async () => {
    for (const withTester of [false, true]) {
      const dir = await fixtureRepo({ 'src/a.ts': 'export const a = 1;\n', 'old.test.ts': "test('one', () => expect(1).toBe(1));\ntest('two', () => expect(2).toBe(2));\n" }, 'base');
      const base = headSha(dir);
      await writeFile(join(dir, 'old.test.ts'), "test('one', () => expect(1).toBe(1));\n");
      await writeFile(join(dir, 'a.test.ts'), "test('a', () => expect(a).toBe(2));\n");
      commitAll(dir, 'the first commit');
      const tested = testedRange(base, headSha(dir));
      await buildA(dir);
      commitAll(dir, 'builder');
      const v = await verifyWorktree({ cwd: dir, base, mode: 'implement', report: report(['src/a.ts', 'old.test.ts', 'a.test.ts']), jail: unjailed(), ...(withTester ? { tested } : {}) });
      expect(v.checks.find((c) => c.name === 'suite held')?.ok).toBe(false);
    }
  });
});

/** A repo whose `src/parser.rs` is `base`, a tester that adds its own case beside the repo's, and a builder's files. */
const fromBase = async (base: string, builder: Readonly<Record<string, string>>): Promise<Left> => {
  const dir = await fixtureRepo({ 'src/parser.rs': base }, 'base');
  const at = headSha(dir);
  await commitFiles(dir, { 'src/parser.rs': base.replace('    #[test]', '    #[test]\n    fn two() { assert_eq!(super::parse(), 2); }\n    #[test]') }, 'tester: a case beside the repo’s');
  const tested = testedRange(at, headSha(dir));
  await commitFiles(dir, builder, 'builder');
  return { dir, base: at, tested };
};

/** A Rust source file with the one case a tester wrote inside it, and the same file with the case gone. */
const PARSER_TESTED = 'pub fn parse() -> u8 { 0 }\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn two() { assert_eq!(super::parse(), 2); }\n}\n';

// Strays row 4, B: a case the tester added inside a source file and the builder then deleted nets to zero against a
// base that never had it. Read from the tester's tip as well, it is a case the builder removed.
describe('the tester’s cases inside a source file are held from its tip too', () => {
  /** `base`: the file as the repo had it before the tester — its own case in it, where the case says so. */
  const heldAfter = async (builder: string, o: { readonly note?: string; readonly base?: string; readonly tester?: string } = {}): Promise<Verification['checks'][number] | undefined> => {
    const note = o.note ?? '';
    const t = o.base === undefined ? await testedThen({ 'src/parser.rs': o.tester ?? PARSER_TESTED }, { 'src/parser.rs': builder }) : await fromBase(o.base, { 'src/parser.rs': builder });
    const v = await verifyWorktree({ cwd: t.dir, base: t.base, mode: 'implement', report: { ...report(['src/parser.rs']), changes: [{ path: 'src/parser.rs', kind: 'modified', note }] }, jail: unjailed(), tested: t.tested });
    return v.checks.find((c) => c.name === 'suite held');
  };

  it('refuses a builder that deletes one, where the base had none', async () => {
    const held = await heldAfter('pub fn parse() -> u8 { 2 }\n');
    expect(held?.ok).toBe(false);
    expect(held?.evidence).toContain('src/parser.rs: 1 cases removed');
  });

  it('says a file read from the base and from the tip once, at its worse: the repo’s case and the tester’s both gone', async () => {
    const held = await heldAfter('pub fn parse() -> u8 { 2 }\n', { base: PARSER_TESTED.replace('fn two()', 'fn repo_own()') });
    expect(held?.evidence).toContain('src/parser.rs: 2 cases removed');
    expect(held?.evidence.split('src/parser.rs')).toHaveLength(2);
  });

  // Strays row 4 C: a count cannot see a case weakened in place — every `#[test]` is still there.
  const WEAKENED = PARSER_TESTED.replace('{ 0 }', '{ 2 }').replace('assert_eq!(super::parse(), 2)', 'assert!(true)');

  it('refuses a builder that weakens one in place, its count kept', async () => {
    const held = await heldAfter(WEAKENED);
    expect(held?.ok).toBe(false);
    expect(held?.evidence).toContain('src/parser.rs: 1 of the tester’s cases changed');
  });

  it('holds the tester’s cases only: one the repo had before the tester stays the count’s to read', async () => {
    const repoOwn = PARSER_TESTED.replace('fn two()', 'fn repo_own()');
    const loosened = repoOwn.replace('{ 0 }', '{ 2 }').replace('fn repo_own() { assert_eq!(super::parse(), 2); }', 'fn two() { assert_eq!(super::parse(), 2); }\n    #[test]\n    fn repo_own() { assert!(super::parse() > 0); }');
    const held = await heldAfter(loosened, { base: repoOwn });
    expect(held).toEqual({ name: 'suite held', ok: true, evidence: '1 file with tests touched, no cases lost' });
  });

  it('leaves the rest of the file to the builder — code around the case, a case of its own, the case formatted — and hears a report that says why', async () => {
    const formatted = 'pub fn parse() -> u8 {\n    2\n}\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn more() { assert!(super::parse() > 1); }\n\n    #[test]\n    fn two() {\n        assert_eq!(\n            super::parse(),\n            2,\n        );\n    }\n}\n';
    expect((await heldAfter(formatted))?.ok).toBe(true);
    expect((await heldAfter(WEAKENED, { note: 'replaced the tester’s assertion, which read the wrong field' }))?.ok).toBe(true);
  });

  // §25.97: read from the base and from the tip, a file neither reading could count is said once — and not counted.
  it('refuses a build that took the file past what the pass can read, whole and as a diff', async () => {
    const held = await heldAfter(`${PARSER_TESTED}${'// generated\n'.repeat(90_000)}`);
    expect(held?.ok).toBe(false);
    expect(held?.evidence).toContain('src/parser.rs: not counted (');
    expect(held?.evidence.split('src/parser.rs')).toHaveLength(2);
  });

  // R20 hl-verify review: a side past what the pass reads left the file to the count, which cannot see a case weakened in
  // place — a builder that took a file near the cap just past it weakened the tester's case and passed.
  it('refuses a case it could not read as written, unless the report says so on the file — and holds none the build left as the tester did', async () => {
    const pad = '// generated\n'.repeat(80_500);
    const past = `${WEAKENED}${pad}${'// more\n'.repeat(500)}`;
    const held = await heldAfter(past, { tester: `${PARSER_TESTED}${pad}` });
    expect(held?.ok).toBe(false);
    expect(held?.evidence).toContain('src/parser.rs: not counted (');
    expect((await heldAfter(past, { tester: `${PARSER_TESTED}${pad}`, note: 'replaced the tester’s assertion, which read the wrong field' }))?.ok).toBe(true);
    const repoOwn = `${PARSER_TESTED.replace('fn two()', 'fn repo_own()')}${pad}${'// more\n'.repeat(500)}`;
    const t = await fromBase(repoOwn, { 'src/lib.rs': 'pub mod parser;\n' });
    const v = await verifyWorktree({ cwd: t.dir, base: t.base, mode: 'implement', report: report(['src/parser.rs']), jail: unjailed(), tested: t.tested });
    expect(v.checks.find((c) => c.name === 'suite held')?.ok).toBe(true);
  });

  it('passes a builder that keeps it and adds its own, and one whose report says on that file that it removed it', async () => {
    const kept = await heldAfter(PARSER_TESTED.replace('{ 0 }', '{ 2 }').replace('    #[test]', '    #[test]\n    fn zero() {}\n    #[test]'));
    expect(kept?.ok).toBe(true);
    const said = await heldAfter('pub fn parse() -> u8 { 2 }\n', { note: 'moved the tester’s case to tests/parse.rs' });
    expect(said?.ok).toBe(true);
  });
});

// Strays note: a builder that arrives on tests already written — a resume, a checkout cut again — is told of them from the
// row's range (§25.79 row 7), and was told of the tester's test files only: tests it wrote inside a source file, which the
// first builder heard of, the later one met first as a rejection.
describe('a later builder, on tests the tester wrote inside a source file', () => {
  onHost('is told of them as the first builder was', async () => {
    const [family = 'codex'] = ADAPTER_IDS;
    const built = PARSER_TESTED.replace('{ 0 }', '{ 2 }');
    const builders: string[] = [];
    const worker = adapterOf(
      (o) =>
        async function* send(input: string): AsyncGenerator<WorkerEvent> {
          const tester = input.startsWith(TESTER_OPENING);
          if (!tester) builders.push(input);
          if (tester) await commitFiles(o.cwd, { 'src/parser.rs': PARSER_TESTED }, 'tester: a case inside the source');
          else if (readIn(o.cwd, 'src/parser.rs') !== built) await commitFiles(o.cwd, { 'src/parser.rs': built }, 'builder: parse');
          yield reportWith(tester ? 'wrote the acceptance test' : 'parse returns two', ['src/parser.rs']);
        },
      capabilityNamed(family, 'plan', ['m-build', 'm-test']),
      'writes',
    );
    const repo = await fixtureRepo({ 'package.json': JSON.stringify({ name: 't', type: 'module', scripts: { test: 'node --test' } }), 'src/parser.rs': 'pub fn parse() -> u8 { 0 }\n' }, 'base');
    const { b } = await observe(worker, repo);
    // A typed done-when is the tester's line to test: Briefy's usual lines go in only where a request asks (decision 26).
    const first = await runOne(b, '1', 'make parse return two\nDone when: parse returns two');
    // The checkout reclaimed, so the second run cuts one again from the task's branch: no tester, the tests already there.
    const row = b.store.tasks();
    gitSync(repo, ['worktree', 'remove', '--force', (row.ok ? row.value[0]?.worktree : null) ?? '']);
    const again = await b.runner?.resume('1');
    await b.stop();
    if (!first.ok) throw new Error(`first builder failed: ${first.error}`);
    if (again?.ok === false) throw new Error(`resumed builder failed: ${again.error}`);
    expect([first.ok, again?.ok]).toEqual([true, true]);
    expect(builders.length).toBeGreaterThan(1);
    expect(builders.filter((input) => !input.includes('each of those tests is held as written'))).toEqual([]);
  }, 60_000);
});

describe('a builder that leaves them alone is judged on its own work, from the tester’s tip', () => {
  it('may fill in a stub the tester committed so its import resolves: only the tester’s test files are guarded', async () => {
    const t = await testedThen({ 'src-sub.ts': 'export const sub = (): number => { throw new Error("not yet"); };\n', 'sub.test.ts': "test('sub', () => expect(sub(3, 1)).toBe(2));\n" }, { 'src-sub.ts': 'export const sub = (a: number, b: number): number => a - b;\n' });
    const v = await verify(t, ['src-sub.ts']);
    expect(guardOf(v)?.ok).toBe(true);
    expect(guardOf(v)?.evidence).toContain('1 test file');
  });

  it('passes the guard with its own code and its own extra tests, and need not report the tester’s files', async () => {
    const t = await afterTheTester(async (d) => {
      await buildA(d);
      await writeFile(join(d, 'b.test.ts'), "test('b', () => expect(a).toBe(2));\n");
      commitAll(d, 'builder: make it pass');
    });
    const v = await verify(t, ['src/a.ts', 'b.test.ts']);
    expect(guardOf(v)?.ok).toBe(true);
    expect(guardOf(v)?.evidence).toContain('none edited');
    // The summary is the builder's: a report naming only what it changed is not "omitting" the tester's tests.
    expect(v.checks.find((c) => c.name === 'summary')?.ok).toBe(true);
  });

  it('and one that committed nothing on top of the tests has committed nothing', async () => {
    const v = await verify(await afterTheTester(() => Promise.resolve()), []);
    expect(v.checks.find((c) => c.name === 'committed')?.evidence).toContain('nothing was committed');
    expect(v.passed).toBe(false);
  });

  it('a task that had no tester has no guard at all', async () => {
    const t = await afterTheTester(async (d) => {
      await buildA(d);
      commitAll(d, 'builder');
    });
    const v = await verifyWorktree({ cwd: t.dir, base: t.base, mode: 'implement', report: report(['src/a.ts', 'a.test.ts']), jail: unjailed() });
    expect(guardOf(v)).toBeUndefined();
  });
});

/** The tester's one acceptance test, committed in its checkout. */
const subTest = (cwd: string): Promise<void> => commitFiles(cwd, { 'sub.test.mjs': "import test from 'node:test';\ntest('sub', () => {});\n" }, 'tester: the acceptance test');

/** `make sub subtract`, run to its end on `worker` in a repo with a test runner: the range its row says was tested. Its
 *  typed done-when is the tester's line to test, as Briefy's usual lines go in only where a request asks (decision 26). */
const testedOn = async (worker: WorkerAdapter): Promise<string> => {
  const repo = await fixtureRepo({ 'package.json': JSON.stringify({ name: 't', type: 'module', scripts: { test: 'node --test' } }) }, 'base');
  const { b } = await observe(worker, repo);
  await runOne(b, '1', 'make sub subtract\nDone when: sub returns its first number less its second');
  const rows = b.store.tasks();
  await b.stop();
  return (rows.ok ? rows.value[0]?.tested : null) ?? '';
};

// §1.51: the tester's leg ends and the daemon reads its tip — unjailed, in a checkout the tester could write, `.git`
// included. Read through that file, the tip was whatever repo the tester named, and the builder was judged from it.
describe('the tester’s tip', () => {
  it('is read through Briefy’s own git dir, never through a .git the tester pointed at a repo of its own', async () => {
    const [family = 'codex'] = ADAPTER_IDS;
    const { decoy, bend } = await decoyGit();
    let bent = false;
    const worker = legAdapter(async function* leg(o, { tester }) {
      if (tester) {
        await subTest(o.cwd);
        bend(o.cwd);
        bent = true;
      }
      yield await Promise.resolve(reportWith(tester ? 'wrote the acceptance test' : 'sub subtracts', []));
    }, capabilityNamed(family, 'plan', ['m-build', 'm-test']));
    const tested = await testedOn(worker);
    expect(bent).toBe(true);
    expect(tested).not.toContain(headSha(decoy));
  }, 60_000);
});

// Only the builder's leg waited out a vendor's usage cap: the tester's leg, a dispute's and a checkpoint ask ran outside
// it, so the refusal ended the tester's leg with no tests written (goal judge, 2026-10-29). Every turn waits now.
describe('a usage cap on the tester’s leg', () => {
  it('is waited out on the same route, and the tester runs again', async () => {
    const [family = 'codex'] = ADAPTER_IDS;
    let asked = 0;
    const worker = legAdapter(async function* leg(o, { tester }) {
      if (tester) asked += 1;
      if (tester && asked === 1) {
        yield { type: 'quota', status: 'rejected', utilization: null, resetsAt: Date.now() + 200, window: 'five_hour' };
        yield { type: 'error', message: 'Codex says included usage is unavailable. Check ChatGPT Settings → Usage and wait for its reset, then retry.' };
        return;
      }
      if (tester) {
        yield { type: 'quota', status: 'allowed', utilization: null, resetsAt: null, window: 'five_hour' };
        await subTest(o.cwd);
      }
      yield reportWith(tester ? 'wrote the acceptance test' : 'sub subtracts', []);
    }, capabilityNamed(family, 'plan', ['m-build', 'm-test']));
    const tested = await testedOn(worker);
    expect(asked).toBe(2);
    expect(tested).not.toBe('');
  }, 60_000);
});
