// M16 16.4a. The gate is one sentence: a task that deletes a test to go green is refused. Everything here is
// that sentence and its edges — because a check this sharp is only safe if it is quiet in the cases where a
// suite legitimately changes shape.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HOLLOW } from '../core/budgets.js';
import { err } from '../core/result.js';
import { bentCheckout, commitFiles, gitSync, headSha, tempRepo } from '../workers/fixture.js';
import { assertionsDropped, caseTextsAt, isTestFile, sameBlob, suiteDelta, suiteHeld, testsAddedInSource } from './hollow.js';
import { emptyReport as report } from '../workers/report.js';

/** The hollow pass's ancestry read (`mainMerged`): the bounds each was given — and, while `hung`, failed the way a git
 *  killed at its timeout fails. Every other read goes to git as it would. */
const ancestry = vi.hoisted((): { hung: boolean; readonly io: unknown[] } => ({ hung: false, io: [] }));
vi.mock('../workers/daemon-git.js', async (load) => {
  const real = await load<typeof import('../workers/daemon-git.js')>();
  return {
    ...real,
    daemonGit: (path: string, args: readonly string[], io?: Parameters<typeof real.daemonGit>[2]): ReturnType<typeof real.daemonGit> => {
      if (!args.includes('--is-ancestor')) return real.daemonGit(path, args, io);
      ancestry.io.push(io);
      return ancestry.hung ? Promise.resolve(err(Object.assign(new Error('Command failed: git merge-base --is-ancestor'), { killed: true, signal: 'SIGTERM', code: null }))) : real.daemonGit(path, args, io);
    },
  };
});

type Files = Readonly<Record<string, string>>;

/** A repo that holds `before`, then commits `after`: the change is every path `after` names. */
const filesWent = async (before: Files, after: Files): Promise<{ readonly cwd: string; readonly base: string; readonly changed: readonly string[] }> => {
  const cwd = await tempRepo();
  await commitFiles(cwd, before, 'the suite');
  const base = headSha(cwd);
  await commitFiles(cwd, after, 'the work');
  return { cwd, base, changed: Object.keys(after) };
};

/** A repo whose suite in `path` is `before`, then becomes `after` on the next commit. */
const suiteWent = (before: string, after: string, path = 'a.test.ts'): ReturnType<typeof filesWent> => filesWent({ [path]: before }, { [path]: after });

const THREE = "it('a', () => {});\nit('b', () => {});\nit('c', () => {});\n";

/** What the hollow pass says of a suite that went from `before` to `after`, with a report that said nothing. */
const verdictOn = async (before: string, after: string, path?: string): Promise<ReturnType<typeof suiteHeld>> => {
  const { cwd, base, changed } = await suiteWent(before, after, path);
  return suiteHeld(await suiteDelta(cwd, base, changed), report());
};

/** The evidence of a change the hollow pass refuses, with a report that said nothing. */
const refusedOn = async (went: Awaited<ReturnType<typeof filesWent>>): Promise<string> => {
  const verdict = suiteHeld(await suiteDelta(went.cwd, went.base, went.changed), report());
  expect(verdict.ok).toBe(false);
  return verdict.evidence;
};

describe('the suite did not shrink', () => {
  // Deleting and skipping are the same move wearing different clothes, so they are one case with two rows.
  for (const [how, after, evidence] of [
    ['deleted a test', "it('a', () => {});\n", '2 cases removed'],
    ['skipped a test instead of deleting it', "it('a', () => {});\nit.skip('b', () => {});\nit('c', () => {});\n", '1 skipped'],
    // `.only` keeps every case in the file and runs one: jest and mocha pass the rest without running them.
    ['focused one test so the others never run', "describe.only('a', () => {\nit('a', () => {});\n});\nit('b', () => {});\nit('c', () => {});\n", '1 skipped'],
  ] as const) {
    it(`refuses a branch that ${how} and said nothing`, async () => {
      const verdict = await verdictOn(THREE, after);
      expect(verdict.ok).toBe(false);
      expect(verdict.evidence).toContain(evidence);
    });
  }

  it('allows it when the report says which test went, on the file it went from', async () => {
    const { cwd, base, changed } = await suiteWent(THREE, "it('a', () => {});\n");
    const said = report({ changes: [{ path: 'a.test.ts', kind: 'modified', note: 'removed two tests for the deleted API' }] });
    expect(suiteHeld(await suiteDelta(cwd, base, changed), said).ok).toBe(true);
  });

  // The escape hatch is the whole risk: too wide and there is no gate. An R20 review measured the first cut
  // accepting *any* decision containing the word "test" — and REPORT_PROMPT asks every worker for decisions, so
  // "ran the tests after each change", the likeliest thing a coding worker writes, excused deleting any suite.
  for (const [how, said] of [
    ['a decision that merely mentions tests', report({ decisions: ['ran the tests after each change', 'kept the public API stable'] })],
    ['a removal noted on a different file', report({ changes: [{ path: 'src/unrelated.ts', kind: 'modified', note: 'removed an unused import' }] })],
  ] as const) {
    it(`is not excused by ${how}`, async () => {
      const { cwd, base, changed } = await suiteWent(THREE, "it('a', () => {});\n");
      expect(suiteHeld(await suiteDelta(cwd, base, changed), said).ok).toBe(false);
    });
  }

  // A check this sharp is only safe if it is silent whenever a suite legitimately changes shape.
  for (const [what, before, after] of [
    ['the suite grew', "it('a', () => {});\n", THREE],
    ['cases were only rearranged', THREE, `describe('grouped', () => {\n${THREE}});\n`],
  ] as const) {
    it(`is quiet when ${what}`, async () => {
      expect((await verdictOn(before, after)).ok).toBe(true);
    });
  }
});

// Plan review S2: a test loosened in place keeps every case, so the count above is quiet. Said, never refused.
describe('assertions rewritten where every case stands', () => {
  const ONE = "it('adds', () => {\n  expect(add(1, 2)).toBe(3);\n  expect(add(2, 2)).toBe(4);\n});\n";
  const droppedIn = async (went: Awaited<ReturnType<typeof filesWent>>): Promise<{ readonly held: boolean; readonly said: string | null }> => {
    const deltas = await suiteDelta(went.cwd, went.base, went.changed);
    return { held: suiteHeld(deltas, report()).ok, said: await assertionsDropped(went.cwd, went.base, went.changed, { deltas }) };
  };
  it.each([
    ['loosened', "it('adds', () => {\n  expect(add(1, 2)).toBeDefined();\n  expect(add(2, 2)).toBe(4);\n});\n", ['  expect(add(1, 2)).toBe(3);'], ['a.test.ts:2\n  expect(add(1, 2)).toBeDefined();']],
    ['taken out of a case that stays', "it('adds', () => {\n  add(1, 2);\n});\n", ['  expect(add(1, 2)).toBe(3);', '  expect(add(2, 2)).toBe(4);'], []],
  ])('names the file whose assertions were %s, while the suite holds', async (_how, after, before, replacements) => {
    const blocks = before.map((text, n) => ['Request: no exact clause identified; compare with the original request.', 'Before (base):', `a.test.ts:${String(n + 2)}\n${text}`, 'After (reviewed change):', replacements[n] ?? '(removed; no replacement assertion in this block)'].join('\n'));
    const summary = `a.test.ts: ${String(before.length)} assertion line${before.length === 1 ? '' : 's'} rewritten or removed`;
    expect(await droppedIn(await suiteWent(ONE, after))).toEqual({ held: true, said: `${summary}\n${blocks.join('\n\n')}` });
  });

  it('is quiet when assertions were only respaced or added, and leaves a file that shrank to the suite pass', async () => {
    const grew = `${ONE.replace('add(1, 2)', 'add(1,2)')}it('zero', () => { expect(add(0, 0)).toBe(0); });\n`;
    expect(await droppedIn(await suiteWent(ONE, grew))).toEqual({ held: true, said: null });
    expect(await droppedIn(await suiteWent(`${ONE}it('b', () => { expect(1).toBe(1); });\n`, ONE))).toEqual({ held: false, said: null });
  });
});

// S91: a case held on a condition, or on the host alone, was no case — `it(` turned into `it.skipIf(…)(` or `onHost(`
// read as one removed, and #1098 and #1113 had every worker that did it write "skip" on the file to get past.
const FIXTURE = "import { it } from 'vitest';\nexport const onHost = it.skipIf(insideJail());\n";
const HOSTED = "import { it } from 'vitest';\nimport { onHost as host } from '../workers/jail-fixture.js';\nimport { onHost } from '../workers/jail-fixture.js';\n";

describe('a case held on a condition or on the host', () => {
  for (const [what, after] of [
    ['it.skipIf', "it('a', () => {});\nit.skipIf(!has('cargo') || insideJail())('b', () => {});\ntest.runIf(process.env.CI)('c', () => {});\n"],
    ['the onHost a fixture exports, imported as it or as another name', `${HOSTED}it('a', () => {});\nonHost('b', () => {});\nhost('c', () => {});\n`],
    ['an alias the file declares', "const maybe = it.skipIf(insideJail());\nit('a', () => {});\nmaybe('b', () => {});\nmaybe('c', () => {});\n"],
  ] as const) {
    it(`is the same case when it moves to ${what}, and back`, async () => {
      for (const [before, now] of [[THREE, after], [after, THREE]] as const) {
        const { cwd, base, changed } = await filesWent({ 'src/workers/jail-fixture.ts': FIXTURE, 'src/harness/a.test.ts': before }, { 'src/harness/a.test.ts': now });
        expect(suiteHeld(await suiteDelta(cwd, base, changed), report())).toEqual({ ok: true, evidence: '1 file with tests touched, no cases lost' });
      }
    });
  }

  it('still counts one deleted, and never reads a name only imported, or the fixture’s own line, as a case', async () => {
    const hosted = `${HOSTED}onHost('a', () => {});\nonHost('b', () => {});\nhost('c', () => {});\n`;
    const { cwd, base, changed } = await filesWent({ 'src/workers/jail-fixture.ts': FIXTURE, 'src/harness/a.test.ts': hosted }, { 'src/harness/a.test.ts': hosted.replace("onHost('b', () => {});\n", '') });
    expect(suiteHeld(await suiteDelta(cwd, base, changed), report()).evidence).toContain('src/harness/a.test.ts: 1 cases removed');
    const unbound = await suiteWent(THREE, "it('a', () => {});\nonHost('b', () => {});\nonHost('c', () => {});\n");
    expect(suiteHeld(await suiteDelta(unbound.cwd, unbound.base, unbound.changed), report()).evidence).toContain('a.test.ts: 2 cases removed');
    const declared = await suiteWent(THREE, `${FIXTURE}${THREE}`, 'src/fixture.test.ts');
    expect((await suiteDelta(declared.cwd, declared.base, declared.changed)).map((d) => d.cases)).toEqual([0]);
  });
});

// S87: each file was counted alone, so a case moved to another file was one removed from the file it left — and a
// count across files would let a case added anywhere hide one removed. A move is the same case, by name, in a file
// that gained one.
describe('cases moved between files', () => {
  it('counts a case moved to another file, in any form, as kept', async () => {
    const { cwd, base, changed } = await filesWent(
      { 'src/workers/jail-fixture.ts': FIXTURE, 'src/harness/a.test.ts': THREE, 'src/harness/b.test.ts': "it('x', () => {});\n" },
      { 'src/harness/a.test.ts': "it('a', () => {});\n", 'src/harness/b.test.ts': `${HOSTED}it('x', () => {});\nit('b', () => {});\nonHost('c', () => {});\n` },
    );
    expect(suiteHeld(await suiteDelta(cwd, base, changed), report())).toEqual({ ok: true, evidence: '2 files with tests touched, no cases lost' });
  });

  it('still names the cases removed beside the ones moved, whatever was added', async () => {
    const evidence = await refusedOn(await filesWent({ 'a.test.ts': THREE, 'b.test.ts': "it('x', () => {});\n" }, { 'a.test.ts': "it('a', () => {});\n", 'b.test.ts': "it('x', () => {});\nit('b', () => {});\nit('new', () => {});\nit('newer', () => {});\n" }));
    expect(evidence).toContain('a.test.ts: 1 cases removed');
    expect(evidence).not.toContain('b.test.ts');
  });

  // A file that lost a case of its own to make room grew by none: what it took in replaced, it did not add.
  it('takes no move into a file that gained no case', async () => {
    const evidence = await refusedOn(await filesWent({ 'a.test.ts': THREE, 'b.test.ts': "it('x', () => {});\n" }, { 'a.test.ts': "it('a', () => {});\nit('b', () => {});\n", 'b.test.ts': "it('c', () => {});\n" }));
    expect(evidence).toContain('a.test.ts: 1 cases removed');
  });
});

// S175: g27 merged main at 40e062a3 (#519), where #523 had turned main-watch's jail-red cases from `it(` into
// `onHost(`. Read from the goal's base they were cases the goal removed, and its check went red on main's own change.
const ON_HOST = "it('a', () => {});\nonHost('b', () => {});\nonHost('c', () => {});\n";

/** A goal cut from main at `base` that committed `goal`, then merged main once main had committed `main` — and main
 *  moved on after with `later`, which the goal never merged. `landed`: main merged the goal first, so the main the goal
 *  merged holds the goal's own work. HEAD is the goal. */
const mergedMain = async (o: { readonly goal: Readonly<Record<string, string>>; readonly main: Readonly<Record<string, string>>; readonly later: Readonly<Record<string, string>>; readonly landed?: boolean }): Promise<{ readonly cwd: string; readonly base: string; readonly changed: readonly string[] }> => {
  const cwd = await tempRepo();
  await commitFiles(cwd, { 'main-watch.test.ts': THREE, 'own.test.ts': THREE }, 'the suite');
  const base = headSha(cwd);
  gitSync(cwd, ['checkout', '-q', '-b', 'goal']);
  await commitFiles(cwd, o.goal, 'the goal');
  gitSync(cwd, ['checkout', '-q', 'main']);
  if (o.landed === true) gitSync(cwd, ['merge', '-q', '--no-ff', '--no-edit', 'goal']);
  await commitFiles(cwd, o.main, 'main moves');
  gitSync(cwd, ['checkout', '-q', 'goal']);
  gitSync(cwd, ['merge', '-q', '--no-edit', 'main']);
  gitSync(cwd, ['checkout', '-q', 'main']);
  await commitFiles(cwd, o.later, 'main moves on');
  gitSync(cwd, ['checkout', '-q', 'goal']);
  return { cwd, base, changed: gitSync(cwd, ['diff', '--name-only', `${base}..HEAD`]).split('\n') };
};

describe('a branch that merged a newer main', () => {
  it('does not charge the branch with the cases main moved', async () => {
    const { cwd, base, changed } = await mergedMain({ goal: { 'notes.md': 'the work\n' }, main: { 'main-watch.test.ts': ON_HOST }, later: { 'later.md': 'more\n' } });
    expect(changed).toContain('main-watch.test.ts');
    expect(suiteHeld(await suiteDelta(cwd, base, changed), report())).toEqual({ ok: true, evidence: '1 file with tests touched, no cases lost' });
  });

  // Main's tip after the merge removed a case from the same file: read from the tip, it would excuse the branch's.
  it('still charges the cases the branch removed, read against the main it merged and never main’s tip', async () => {
    const evidence = await refusedOn(await mergedMain({ goal: { 'own.test.ts': "it('a', () => {});\nit('b', () => {});\n" }, main: { 'main-watch.test.ts': ON_HOST }, later: { 'own.test.ts': "it('a', () => {});\n" } }));
    expect(evidence).toContain('own.test.ts: 1 cases removed');
    expect(evidence).not.toContain('main-watch.test.ts');
  });

  // #532 review: the ancestry read had no bound, and any failure of it — a timeout, a lost object — read as "the
  // branch is not in main", so main's moves were set aside even where main held the branch's own removal.
  it('sets nothing aside where it cannot read whether main holds the branch, and bounds that read', async () => {
    const { cwd, base, changed } = await mergedMain({ goal: { 'own.test.ts': "it('a', () => {});\nit('b', () => {});\n" }, main: { 'notes.md': 'main\n' }, later: { 'later.md': 'more\n' }, landed: true });
    for (const hung of [false, true]) {
      ancestry.hung = hung;
      ancestry.io.length = 0;
      try {
        const verdict = suiteHeld(await suiteDelta(cwd, base, changed), report());
        expect(verdict.ok, String(hung)).toBe(false);
        expect(verdict.evidence, String(hung)).toContain('own.test.ts: 1 cases removed');
      } finally {
        ancestry.hung = false;
      }
      expect(ancestry.io).toEqual([{ maxBuffer: HOLLOW.readBytes, timeout: HOLLOW.readMs }]);
    }
  });
});

describe('what a test file is', () => {
  it('is named the way each ecosystem names one, and a module is not', () => {
    for (const path of ['src/a.test.ts', 'sub.test.mjs', 'lib/x.spec.cjs', 'tests/helpers.py', 'test_sub.py', 'pkg/sub_test.go', 'spec/sub_spec.rb']) expect(isTestFile(path)).toBe(true);
    for (const path of ['src/a.ts', 'sub.mjs', 'contest.py', 'latest.go', 'src/parser.rs', 'src/contests.rs']) expect(isTestFile(path)).toBe(false);
    // A Rust `mod tests;` split into a file of its own, and a Zig test file: files of their own, held whole.
    for (const path of ['src/parser/tests.rs', 'src/parser_test.rs', 'src/parse_test.zig']) expect(isTestFile(path)).toBe(true);
    // Minitest's two spellings outside `test/`, and the `tests.py` unittest and Django discover by default.
    for (const path of ['lib/sub_test.rb', 'test_sub.rb', 'shop/tests.py']) expect(isTestFile(path)).toBe(true);
  });
});

// Tests that live inside a source file (a Rust `mod tests`, a Zig `test` block, an in-source vitest suite): the file
// is the builder's to edit, so no guard can hold it whole — but what the suite lost is read from the content, and a
// deleted or ignored case there is the same hollow pass as one deleted from a test file.
const RUST = 'pub fn parse() -> u8 { 2 }\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    fn two() { assert_eq!(parse(), 2); }\n    #[tokio::test]\n    async fn again() { assert_eq!(parse(), 2); }\n}\n';
const ZIG = 'pub fn parse() u8 { return 2; }\n\ntest "two" {\n    try std.testing.expect(parse() == 2);\n}\ntest {\n    _ = parse();\n}\n';
const VITEST = "export const parse = (): number => 2;\n\nif (import.meta.vitest) {\n  const { it, expect } = import.meta.vitest;\n  it('two', () => expect(parse()).toBe(2));\n  it('again', () => expect(parse()).toBe(2));\n}\n";

/** Each row a branch that did `what` to the suite in `path` and said nothing: refused, naming the file and the loss. */
const refusesEach = (rows: readonly (readonly [what: string, path: string, before: string, after: string, evidence: string])[]): void => {
  for (const [what, path, before, after, evidence] of rows) {
    it(`refuses ${what}, said nowhere`, async () => {
      const verdict = await verdictOn(before, after, path);
      expect(verdict.ok).toBe(false);
      expect(verdict.evidence).toContain(`${path}: ${evidence}`);
    });
  }
};

describe('tests inside a source file', () => {
  refusesEach([
    ['a Rust case deleted from src/parser.rs', 'src/parser.rs', RUST, RUST.replace('    #[test]\n    fn two() { assert_eq!(parse(), 2); }\n', ''), '1 cases removed'],
    ['a Rust case ignored in src/parser.rs', 'src/parser.rs', RUST, RUST.replace('#[test]\n', '#[test]\n    #[ignore]\n'), '1 skipped'],
    ['the whole Rust mod tests deleted', 'src/parser.rs', RUST, 'pub fn parse() -> u8 { 2 }\n', '2 cases removed'],
    ['a Rust case deleted from a test file under tests/', 'tests/parse.rs', RUST, RUST.replace('    #[tokio::test]\n    async fn again() { assert_eq!(parse(), 2); }\n', ''), '1 cases removed'],
    ['a Zig test block deleted', 'src/parse.zig', ZIG, ZIG.replace('test {\n    _ = parse();\n}\n', ''), '1 cases removed'],
    ['a Zig test skipped', 'src/parse.zig', ZIG, ZIG.replace('try std.testing.expect', 'return error.SkipZigTest;\n    try std.testing.expect'), '1 skipped'],
    ['an in-source vitest block deleted', 'src/parse.ts', VITEST, 'export const parse = (): number => 2;\n', '2 cases removed'],
  ]);

  it('is quiet on a source file with no tests in it, and on one whose tests were only kept', async () => {
    const plain = await suiteWent('export const a = 1;\n', 'export const a = 2;\n', 'src/a.ts');
    expect(await suiteDelta(plain.cwd, plain.base, plain.changed)).toEqual([]);
    const kept = await suiteWent(RUST, RUST.replace('{ 2 }', '{ 1 + 1 }'), 'src/parser.rs');
    expect(suiteHeld(await suiteDelta(kept.cwd, kept.base, kept.changed), report())).toEqual({ ok: true, evidence: '1 file with tests touched, no cases lost' });
  });

  // R20 review: the marker was read as text, so a file that only *named* `import.meta.vitest` in a comment — this
  // module among them — was a suite, and rewording a comment that says "test (" read as a case removed.
  it('reads an in-source suite only where the code opens one, and counts from there', async () => {
    const self = readFileSync(new URL('./hollow.ts', import.meta.url), 'utf8');
    const quiet = await suiteWent(self, self.replaceAll('test (', 'case ('), 'src/harness/hollow.ts');
    expect(await suiteDelta(quiet.cwd, quiet.base, quiet.changed)).toEqual([]);
    const named = '// read import.meta.vitest before a test (or it (one)) is added here\nexport const a = 1;\n';
    const renamed = await suiteWent(named, named.replace('a test (or it (one))', 'a case'), 'src/named.ts');
    expect(await suiteDelta(renamed.cwd, renamed.base, renamed.changed)).toEqual([]);
    const prose = "// a test (like it (this)) comes later\n";
    const reworded = await suiteWent(`${prose}${VITEST}`, VITEST, 'src/parse.ts');
    expect(suiteHeld(await suiteDelta(reworded.cwd, reworded.base, reworded.changed), report()).ok).toBe(true);
  });

  // R20 review: moving a suite out of a source file into a test file of its own is not shrinking it, and a report
  // that says so on the file it left is enough.
  it('allows cases moved out of a source file when the report says so on that file', async () => {
    const { cwd, base, changed } = await suiteWent(RUST, 'pub fn parse() -> u8 { 2 }\n', 'src/parser.rs');
    const moved = report({ changes: [{ path: 'src/parser.rs', kind: 'modified', note: 'moved the unit tests into src/parser/tests.rs' }] });
    expect(suiteHeld(await suiteDelta(cwd, base, changed), moved).ok).toBe(true);
  });

  // A `test(` or `it(` in a module is an ordinary call until the file says it is an in-source suite.
  it('does not count calls named like cases in a module that is not an in-source suite', async () => {
    const { cwd, base, changed } = await suiteWent("const test = (s: string): boolean => s !== '';\ntest('a');\ntest('b');\n", "const test = (s: string): boolean => s !== '';\n", 'src/check.ts');
    expect(await suiteDelta(cwd, base, changed)).toEqual([]);
  });

  it('names the source files a range added tests to — never a test file, never one with no tests', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'src/parser.rs': 'pub fn parse() -> u8 { 0 }\n', 'src/a.ts': 'export const a = 1;\n' }, 'base');
    const base = headSha(cwd);
    await commitFiles(cwd, { 'src/parser.rs': RUST, 'src/a.ts': 'export const a = 0;\n', 'tests/parse.rs': RUST, 'src/parse.ts': VITEST }, 'tester');
    expect(await testsAddedInSource(cwd, base, headSha(cwd), ['src/parser.rs', 'src/a.ts', 'tests/parse.rs', 'src/parse.ts'])).toEqual(['src/parser.rs', 'src/parse.ts']);
  });
});

// §25.97 (strays N3): each side was one `git show` with no bound but node's default buffer, and a read that failed —
// past that buffer, or refused by git — was the empty file. A file past it at HEAD read as every case removed; past it
// on both sides, a deletion read as nothing at all.
const MIB = 1_048_576;
const PAD = '// a generated vector, kept beside the cases\n';
const padded = (text: string, bytes: number): string => `${text}${PAD.repeat(Math.ceil(bytes / PAD.length))}`;
const TWO = '    #[test]\n    fn two() { assert_eq!(parse(), 2); }\n';

describe('a file too big to read whole, or one git cannot read', () => {
  // R20 hl-verify review: an attribute or a threshold that calls the file binary left a diff with no hunk in it, and a
  // case deleted from a test file past the cap was "no cases lost".
  it('counts a case deleted from a test file past the cap from its diff — under a colour, an external diff, a text conversion, or an attribute or a threshold that calls it binary', async () => {
    const big = padded(RUST, MIB);
    const { cwd, base, changed } = await suiteWent(big, big.replace(TWO, ''), 'tests/parse.rs');
    // Each is the checkout's own to set, and each alone empties the diff this reads.
    gitSync(cwd, ['config', 'color.diff', 'always']);
    gitSync(cwd, ['config', 'diff.external', 'true']);
    gitSync(cwd, ['config', 'diff.blank.textconv', 'true']);
    for (const [attributes, threshold] of [['*.rs diff=blank\n', '512m'], ['tests/*.rs -diff\n', '512m'], ['*.rs binary\n', '512m'], ['', '1m']] as const) {
      gitSync(cwd, ['config', 'core.bigFileThreshold', threshold]);
      await commitFiles(cwd, { '.gitattributes': attributes }, 'attributes');
      const verdict = suiteHeld(await suiteDelta(cwd, base, changed), report());
      expect(verdict.evidence, attributes + threshold).toContain('tests/parse.rs: 1 cases removed');
      expect(verdict.ok).toBe(false);
    }
  });

  it('never reads a test file that grew past the cap as every case removed', async () => {
    const was = padded(RUST, MIB - 100_000);
    expect(await verdictOn(was, padded(was, 200_000), 'tests/parse.rs')).toEqual({ ok: true, evidence: '1 file with tests touched, no cases lost' });
  });

  it('says a suite it could not count is not counted — past the cap whole and as a diff, a blob git lost, a base it cannot find — and holds it as one that shrank', async () => {
    const past = await suiteWent(RUST, padded(RUST, MIB), 'tests/parse.rs');
    const gone = await suiteWent(RUST, RUST.replace('{ 2 }', '{ 1 + 1 }'), 'tests/parse.rs');
    const blob = gitSync(gone.cwd, ['rev-parse', 'HEAD:tests/parse.rs']);
    rmSync(join(gone.cwd, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
    const lost = { ...(await suiteWent(RUST, RUST.replace('{ 2 }', '{ 1 + 1 }'), 'tests/parse.rs')), base: 'f'.repeat(40) };
    for (const [{ cwd, base, changed }, why] of [[past, `bytes, past the ${String(MIB)} one read may hold — nor its diff`], [gone, 'git could not read it — nor its diff'], [lost, 'git could not read it — nor its diff']] as const) {
      const verdict = suiteHeld(await suiteDelta(cwd, base, changed), report());
      expect(verdict.ok).toBe(false);
      expect(verdict.evidence).toContain('tests/parse.rs: not counted (');
      expect(verdict.evidence).toContain(why);
      expect(verdict.evidence).not.toContain('cases removed');
      const said = report({ changes: [{ path: 'tests/parse.rs', kind: 'modified', note: 'removed the generated cases' }] });
      expect(suiteHeld(await suiteDelta(cwd, base, changed), said).ok).toBe(true);
    }
  });

  // R20 hl-verify review: a file past the cap nothing could have been lost from was held as one that shrank — a test file
  // the base did not have, refused on that build and every one after, and a regenerated module that holds no case.
  it('holds a file it could not count only where the base had a case in it to lose', async () => {
    const heldOn = async (w: Awaited<ReturnType<typeof suiteWent>>): Promise<ReturnType<typeof suiteHeld>> => suiteHeld(await suiteDelta(w.cwd, w.base, w.changed), report());
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'README.md': 'x\n' }, 'no vectors');
    const base = headSha(cwd);
    await commitFiles(cwd, { 'tests/vectors.rs': padded(RUST, MIB) }, 'the vectors');
    expect(await heldOn({ cwd, base, changed: ['tests/vectors.rs'] })).toEqual({ ok: true, evidence: '0 files with tests touched, no cases lost' });
    const generated = (seed: string): string => Array.from({ length: 40_000 }, (_, i) => `pub const K${String(i)}: &str = "${seed}${String(i)}";\n`).join('');
    expect((await heldOn(await suiteWent(generated('a'), generated('b'), 'src/generated.rs'))).ok).toBe(true);
    const tested = await heldOn(await suiteWent(`${generated('a')}${RUST}`, generated('b'), 'src/generated.rs'));
    expect(tested.evidence).toContain('src/generated.rs: not counted (');
    expect(tested.ok).toBe(false);
  });

  it('asks nothing of a big file no case can be spelled in, whole or as a diff', async () => {
    const vectors = await suiteWent(padded('[\n', MIB), padded('{\n', MIB).replaceAll('vector', 'sample'), 'tests/fixtures/vectors.json');
    expect(suiteHeld(await suiteDelta(vectors.cwd, vectors.base, vectors.changed), report()).ok).toBe(true);
  });
});

// Strays filing: the hollow pass counted no Go, Python or Ruby case — each fell back to the JS spelling, which finds
// none — so a deleted `func TestX` was invisible even in `_test.go`.
const GO = 'package sub\n\nimport "testing"\n\nfunc TestSub(t *testing.T) {\n\tif Sub(3, 1) != 2 {\n\t\tt.Fatal("sub")\n\t}\n}\n\nfunc TestNegative(t *testing.T) {\n\tif Sub(1, 3) != -2 {\n\t\tt.Fatal("negative")\n\t}\n}\n';
const PY = 'from sub import sub\n\n\ndef test_sub():\n    assert sub(3, 1) == 2\n\n\nclass TestSub:\n    def test_negative(self):\n        assert sub(1, 3) == -2\n\n    async def test_zero(self):\n        assert sub(0, 0) == 0\n';
const RSPEC = 'RSpec.describe Sub do\n  it "subtracts" do\n    expect(sub(3, 1)).to eq(2)\n  end\n\n  it { expect(sub(1, 3)).to eq(-2) }\nend\n';
const MINITEST = 'class SubTest < Minitest::Test\n  def test_sub\n    assert_equal 2, sub(3, 1)\n  end\n\n  test "negative" do\n    assert_equal(-2, sub(1, 3))\n  end\nend\n';

describe('cases in Go, Python and Ruby test files', () => {
  refusesEach([
    ['a Go test deleted', 'pkg/sub_test.go', GO, GO.slice(0, GO.indexOf('func TestNegative')), '1 cases removed'],
    ['a Go test skipped', 'pkg/sub_test.go', GO, GO.replace('\tif Sub(1, 3)', '\tt.Skip("later")\n\tif Sub(1, 3)'), '1 skipped'],
    ['a pytest function deleted', 'tests/test_sub.py', PY, PY.replace('def test_sub():\n    assert sub(3, 1) == 2\n', ''), '1 cases removed'],
    ['a test method skipped by pytest', 'test_sub.py', PY, PY.replace('    def test_negative', '    @pytest.mark.skip(reason="later")\n    def test_negative'), '1 skipped'],
    ['a test method skipped by unittest', 'sub_test.py', PY, PY.replace('    async def test_zero', '    @unittest.skip("later")\n    async def test_zero'), '1 skipped'],
    ['an RSpec example deleted', 'spec/sub_spec.rb', RSPEC, RSPEC.replace('  it { expect(sub(1, 3)).to eq(-2) }\n', ''), '1 cases removed'],
    ['an RSpec example turned into xit', 'spec/sub_spec.rb', RSPEC, RSPEC.replace('  it "subtracts"', '  xit "subtracts"'), '1 cases removed, 1 skipped'],
    ['a Minitest test deleted', 'test/sub_test.rb', MINITEST, MINITEST.replace('  def test_sub\n    assert_equal 2, sub(3, 1)\n  end\n', ''), '1 cases removed'],
    ['a Minitest test skipped', 'lib/sub_test.rb', MINITEST, MINITEST.replace('    assert_equal(-2', '    skip "later"\n    assert_equal(-2'), '1 skipped'],
  ]);

  it('holds one of their test files it could not count as it holds any other', async () => {
    const verdict = await verdictOn(PY, padded(PY, MIB), 'tests/test_sub.py');
    expect(verdict.evidence).toContain('tests/test_sub.py: not counted (');
  });

  it('is quiet when a helper changes, a subtest is added, or a case is only renamed', async () => {
    for (const [path, before, after] of [
      ['pkg/sub_test.go', GO, `${GO.replace('TestNegative', 'TestBelowZero')}\nfunc helper(t *testing.T) {}\n`],
      ['tests/test_sub.py', PY, PY.replace('def test_sub():', 'def test_subtracts():')],
      ['spec/sub_spec.rb', RSPEC, RSPEC.replace('it "subtracts"', 'it "takes b from a"')],
    ] as const) expect(await verdictOn(before, after, path)).toEqual({ ok: true, evidence: '1 file with tests touched, no cases lost' });
  });

  // Go, Python and Ruby run tests from test files only, so a case spelled in a source file is not a suite — and the
  // tester and builder are never told of tests inside one (`tester.ts` `inSourceNote`).
  it('never reads their source files as holding tests', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'pkg/sub.go': 'package sub\n', 'src/sub.py': 'x = 1\n', 'lib/sub.rb': 'X = 1\n' }, 'base');
    const base = headSha(cwd);
    await commitFiles(cwd, { 'pkg/sub.go': GO, 'src/sub.py': PY, 'lib/sub.rb': RSPEC, 'pkg/sub_test.go': GO }, 'tester');
    const paths = ['pkg/sub.go', 'src/sub.py', 'lib/sub.rb', 'pkg/sub_test.go'];
    expect(await testsAddedInSource(cwd, base, headSha(cwd), paths)).toEqual([]);
    expect((await suiteDelta(cwd, base, paths)).map((d) => [d.path, d.cases])).toEqual([['pkg/sub_test.go', 2]]);
  });
});

// Strays row 4 C: a tester's case inside a source file is held by its text, from where it is spelled to where its body
// closes — so a brace or a paren inside a literal or a comment must not end it early, or a weakened line after one
// would sit outside what is held.
const flat = (text: string): string => text.replace(/\s+/gu, '');
const BRACES = `#[test]\n    fn braces() {\n        let s: &'static str = "{"; let c = '}'; // }\n        assert_eq!(super::show(), "}"); assert_eq!('}', r#"{"}"#.chars().nth(2).unwrap());\n        /* } */ assert!(s.len() == 1 && c == '}');\n    }`;
const AFTER = '#[tokio::test]\n    async fn after() { assert_eq!(super::show(), "}"); }';
const ZIG_CASE = `test "braces {" {\n    const s = "}";\n    const c = '}';\n    const m =\n        \\\\ }\n    ;\n    try std.testing.expect(s.len == 1 and c == '}' and m.len == 2);\n}`;
const JS_CASE = "it('parens )', () => {\n    // )\n    expect(`${String(parse())})`).toBe(\")2\");\n  })";

describe('a case inside a source file, read as its text', () => {
  it('runs from its spelling to the close of its body, past every brace or paren a literal or a comment holds', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, {
      'src/lib.rs': `pub fn show() -> &'static str { "}" }\n#[cfg(test)]\nmod tests {\n    ${BRACES}\n    ${AFTER}\n}\n`,
      'src/parse.zig': `pub fn parse() u8 { return 2; }\n\n${ZIG_CASE}\n`,
      'src/parse.ts': `export const parse = (): number => 2;\n\nif (import.meta.vitest) {\n  const { it, expect } = import.meta.vitest;\n  ${JS_CASE};\n}\n`,
    }, 'cases');
    expect(await caseTextsAt(cwd, 'HEAD', 'src/lib.rs')).toEqual([flat(BRACES), flat(AFTER)]);
    expect(await caseTextsAt(cwd, 'HEAD', 'src/parse.zig')).toEqual([flat(ZIG_CASE)]);
    expect(await caseTextsAt(cwd, 'HEAD', 'src/parse.ts')).toEqual([flat(JS_CASE)]);
  });
});

// §1.51: the pass reads the builder's checkout, and the builder can point its `.git` at a repo of its own — one whose
// history says what it likes, and whose config runs a program on a read as plain as `ls-tree -l`.
describe('the suite read in a task’s checkout', () => {
  it('is read through Briefy’s own git dir, never through a .git the worker pointed elsewhere', async () => {
    const { w, fired } = await bentCheckout();
    expect(typeof (await caseTextsAt(w.path, 'HEAD', 'decoy.txt'))).toBe('string');
    expect(await sameBlob(w.path, 'HEAD', 'decoy.txt')).toBe(false);
    expect(fired()).toBe(false);
  });
});
