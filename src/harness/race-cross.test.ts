// Running beats reading (task row 32, lever 7): each finished attempt against the tests the others wrote — those files
// alone, each run by itself, read case by case (2026-11-16).
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ok } from '../core/result.js';
import { commitAll, commitFiles, fixtureRepo, tempDir } from '../workers/fixture.js';
import { crossPassed, crossRuns } from './race-cross.js';
import type { Check } from './verify.js';
import { onHost } from '../workers/jail-fixture.js';
import { sharedChecksBy } from '../workers/shared-checks.js';

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const TEST = (body: string): string => `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { adult } from './age.js';\n${body}\n`;

/** Two attempts at "adult(age): 18 and over": `right` gets the boundary right and tests it; `wrong` uses `>` and
 *  tests only an easy case. */
const twoAttempts = async (): Promise<{ readonly repo: string; readonly base: string }> => {
  const repo = await fixtureRepo({ 'package.json': '{"type":"module"}', '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'node --test', scoped: 'node --test {tests}' }] }) }, 'base');
  const base = sh(repo, 'rev-parse', 'HEAD');
  const attempt = async (branch: string, impl: string, test: string): Promise<void> => {
    sh(repo, 'checkout', '-q', '-b', branch, base);
    await commitFiles(repo, { 'src/age.js': `export const adult = (age) => ${impl};\n`, [`src/age-${branch}.test.js`]: TEST(test) }, branch);
  };
  await attempt('right', 'age >= 18', "test('eighteen is adult', () => assert.equal(adult(18), true));");
  await attempt('wrong', 'age > 18', "test('thirty is adult', () => assert.equal(adult(30), true));");
  sh(repo, 'checkout', '-q', 'main');
  return { repo, base };
};

describe('crossPassed', () => {
  onHost('scores each attempt by the attempts’ tests it passes, its own included, in the jail', async () => {
    const { repo, base } = await twoAttempts();
    const scores = await crossPassed(repo, [
      { id: '1', branch: 'right', base },
      { id: '2', branch: 'wrong', base },
    ]);
    expect(Object.fromEntries(scores)).toEqual({ '1': 2, '2': 1 });
    expect(sh(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  });
  it('runs nothing with fewer than two finished', async () => {
    const { repo, base } = await twoAttempts();
    expect((await crossPassed(repo, [{ id: '1', branch: 'right', base }])).size).toBe(0);
  });
});

/** vitest 4.1.11's own words for one file's run, as a run by hand printed them (2026-11-16): a file that cannot load,
 *  each failed case with the first error under it, and the tally. */
const said = {
  green: (n: number): Check => ({ name: 'test', ok: true, evidence: ` Test Files  1 passed (1)\n      Tests  ${String(n)} passed (${String(n)})` }),
  unloaded: (file: string): Check => ({ name: 'test', ok: false, evidence: ` FAIL  ${file} [ ${file} ]\nError: Cannot find module './age.js' imported from /tmp/app/${file}\n Test Files  1 failed (1)\n      Tests  no tests` }),
  red: (file: string, name: string, error: string): Check => ({ name: 'test', ok: false, evidence: ` FAIL  ${file} > ${name}\n${error}\n ❯ ${file}:4:53\n Test Files  1 failed (1)\n      Tests  1 failed | 1 passed (2)` }),
};
const [RIGHT, OLD, WRONG, NAMED] = ['src/age-right.test.js', 'src/age-old.test.js', 'src/age-wrong.test.js', 'src/age-named.test.js'];
const PS = (file: string): Check => said.red(file, 'reads ps', 'Error: spawn ps EPERM');
const LIMIT = said.red(NAMED, 'limit is eighteen', 'AssertionError: expected undefined to be 18');
/** What each file says on each checkout. `src/old.test.js`, red wherever it runs, is the suite's and nobody's rival. */
const SAID: Readonly<Record<string, Readonly<Record<string, Check>>>> = {
  base: { [RIGHT]: said.unloaded(RIGHT), [OLD]: said.green(1), [WRONG]: said.unloaded(WRONG), [NAMED]: said.unloaded(NAMED) },
  right: { [RIGHT]: said.green(2), [WRONG]: PS(WRONG), [NAMED]: LIMIT },
  wrong: { [RIGHT]: said.red(RIGHT, 'adult > eighteen is adult', 'AssertionError: expected false to be true // Object.is equality'), [WRONG]: PS(WRONG), [NAMED]: LIMIT },
  named: { [RIGHT]: said.green(2), [WRONG]: PS(WRONG), [NAMED]: said.green(2) },
  quiet: { [RIGHT]: said.green(2), [WRONG]: PS(WRONG), [NAMED]: LIMIT },
};

/** Three attempts at adult(age) over a base whose suite holds a red of its own: `right`, and a test of its own that passes
 *  on the base too; `wrong`, `>`, with a case the jail refuses everywhere; `named`, right, exporting `LIMIT` its test
 *  reads. With a runner that answers from `SAID`, each call it took kept as `<checkout> <file>`. */
const threeAttempts = async (o: { readonly base?: (repo: string) => Promise<void> } = {}) => {
  const repo = await fixtureRepo({ 'package.json': '{"type":"module"}', '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'vt run', scoped: 'vt run {tests}' }] }), 'src/old.test.js': '// red\n' }, 'base');
  await o.base?.(repo);
  const base = sh(repo, 'rev-parse', 'HEAD');
  const shas = new Map([[base, 'base']]);
  const attempt = async (branch: string, files: Readonly<Record<string, string>>): Promise<void> => {
    sh(repo, 'checkout', '-q', '-b', branch, base);
    await commitFiles(repo, files, branch);
    shas.set(sh(repo, 'rev-parse', 'HEAD'), branch);
  };
  await attempt('right', { 'src/age.js': 'export const adult = (age) => age >= 18;\n', [RIGHT]: "import { adult } from './age.js';\n", [OLD]: '// passes before the build\n' });
  await attempt('wrong', { 'src/age.js': 'export const adult = (age) => age > 18;\n', [WRONG]: "import { adult } from './age.js';\n" });
  await attempt('named', { 'src/age.js': 'export const adult = (age) => age >= 18;\nexport const LIMIT = 18;\n', [NAMED]: "import { adult, LIMIT } from './age.js';\n" });
  await attempt('quiet', { 'src/age.js': 'export const adult = (age) => age >= 18;\n' });
  sh(repo, 'checkout', '-q', 'main');
  const calls: string[] = [];
  const runner = (dir: string) => ok((c: { readonly run: string }): Promise<Check> => {
    const [at, file] = [shas.get(sh(dir, 'rev-parse', 'HEAD')) ?? '?', /'([^']+)'$/u.exec(c.run)?.[1] ?? c.run];
    calls.push(`${at} ${file}`);
    return Promise.resolve(SAID[at]?.[file] ?? said.red(file, 'the suite', 'AssertionError: red'));
  });
  return { repo, calls, runner, done: [{ id: '1', branch: 'right', base }, { id: '2', branch: 'wrong', base }, { id: '3', branch: 'named', base }] };
};
/** The three cross-run: each pair's verdict, and every run the runner was asked for. */
const crossed = async (): Promise<{ readonly repo: string; readonly calls: readonly string[]; readonly runs: Awaited<ReturnType<typeof crossRuns>> }> => {
  const { repo, calls, runner, done } = await threeAttempts();
  return { repo, calls, runs: await crossRuns(repo, done, { runner }) };
};
const verdict = (runs: Awaited<ReturnType<typeof crossRuns>>, attempt: string, rival: string) => runs.find((r) => r.attempt === attempt && r.rival === rival);

describe('crossRuns', () => {
  it('runs only the rivals’ own test files, each alone, and never the suite', async () => {
    const { repo, calls } = await crossed();
    // Once each on the base; then on each attempt its own files that bind there, and each rival's: 4 + 3 × 3.
    expect(calls).toEqual([`base ${OLD}`, `base ${RIGHT}`, `base ${WRONG}`, `base ${NAMED}`, `right ${RIGHT}`, `right ${WRONG}`, `right ${NAMED}`, `wrong ${WRONG}`, `wrong ${RIGHT}`, `wrong ${NAMED}`, `named ${NAMED}`, `named ${RIGHT}`, `named ${WRONG}`]);
    expect(calls.filter((c) => c.endsWith('src/old.test.js'))).toEqual([]);
    expect(sh(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  });

  it('runs them as the checks of every attempt at once', async () => {
    const { repo, runner, done } = await threeAttempts(), asked = vi.fn(() => Promise.resolve(null)), stop = sharedChecksBy(repo, asked);
    try { await crossRuns(repo, done, { runner }); } finally { stop(); }
    expect(new Set(asked.mock.calls.map((call) => JSON.stringify(call)))).toEqual(new Set([JSON.stringify([['1', '2', '3']])]));
  });

  it('names each case that counts against an attempt by its full name, with the cases it ran', async () => {
    const { runs } = await crossed();
    expect(verdict(runs, '2', '1')).toEqual({ attempt: '2', rival: '1', ran: 2, failed: [`${RIGHT} > adult > eighteen is adult`], unrun: [], unbound: [OLD] });
  });

  // 2026-11-09: a right build that did not export `MISSES` read it as `undefined`, and three assertions failed.
  it('never counts a test that could not run against the build: a name it does not export', async () => {
    const { runs } = await crossed();
    const needs = { name: `${NAMED} > limit is eighteen`, why: 'needs LIMIT from ./age.js, which this build has not got' };
    expect([verdict(runs, '1', '3'), verdict(runs, '2', '3')]).toEqual([
      { attempt: '1', rival: '3', ran: 2, failed: [], unrun: [needs], unbound: [] },
      { attempt: '2', rival: '3', ran: 2, failed: [], unrun: [needs], unbound: [] },
    ]);
  });

  it('counts a case only where its author passed it, in a file red on the base', async () => {
    const { runs, calls } = await crossed();
    expect(verdict(runs, '1', '2')).toEqual({ attempt: '1', rival: '2', ran: 2, failed: [], unrun: [{ name: `${WRONG} > reads ps`, why: "red on its author's checkout too" }], unbound: [] });
    expect(verdict(runs, '3', '1')?.unbound).toEqual([OLD]);
    expect(calls.filter((c) => c.endsWith(OLD))).toEqual([`base ${OLD}`]);
  });

  it('counts no red of a run in the sandbox where its author’s run had none, and counts it where both ran alike', async () => {
    const { repo, runner, done } = await threeAttempts(), boxed = 'its lockfile is not the repo’s';
    const ranIn = (how: Readonly<Record<string, Pick<Check, 'open' | 'boxed'>>>) => crossRuns(repo, done, { runner: (dir) => {
      const run = runner(dir), at = sh(dir, 'log', '-1', '--format=%s');
      return run.ok ? ok(async (c) => ({ ...await run.value(c), ...how[at] })) : run;
    } });
    const mixed = verdict(await ranIn({ right: { open: true }, wrong: { boxed } }), '2', '1');
    expect([mixed?.failed, mixed?.unrun]).toEqual([[], [{ name: `${RIGHT} > adult > eighteen is adult`, why: `one of the two runs was in Briefy’s sandbox and the other was not: ${boxed}` }]]);
    for (const alike of [{ open: true }, { boxed }] as const) expect(verdict(await ranIn({ right: alike, wrong: alike }), '2', '1')?.failed).toEqual([`${RIGHT} > adult > eighteen is adult`]);
  });

  it('writes a rival’s test only inside the checkout: where a link of the attempt stands on its path it does not run, and says why', async () => {
    const { repo, runner, done } = await threeAttempts(), elsewhere = await tempDir(), kept = join(elsewhere, 'kept');
    writeFileSync(kept, 'as it was');
    sh(repo, 'checkout', '-q', 'wrong');
    symlinkSync(kept, join(repo, RIGHT));
    commitAll(repo, 'a link where the rival has its test');
    sh(repo, 'checkout', '-q', 'main');
    const runs = await crossRuns(repo, done, { runner });
    expect(verdict(runs, '2', '1')?.unrun).toEqual([{ name: RIGHT, why: 'a link or a file stands on its path' }]);
    expect(readFileSync(kept, 'utf8')).toBe('as it was');
  });

  // A rival judged with the files of the rival laid before it would be a wrong result.
  it('runs no more rivals in a checkout that was not given back after one, and says why', async () => {
    const { repo, calls, runner, done } = await threeAttempts();
    const spoiling = (dir: string): ReturnType<typeof runner> => {
      const run = runner(dir);
      return run.ok ? ok(async (c) => {
        const out = await run.value(c);
        // A repository of its own where the rival's test was, which `git clean` leaves where it is.
        if (calls.at(-1) === `base ${RIGHT}`) { rmSync(join(dir, RIGHT)); mkdirSync(join(dir, RIGHT)); sh(join(dir, RIGHT), 'init', '-q'); }
        return out;
      }) : run;
    };
    const runs = await crossRuns(repo, done, { runner: spoiling });
    expect(calls.filter((c) => c.startsWith('base '))).toEqual([`base ${OLD}`, `base ${RIGHT}`]);
    expect(verdict(runs, '1', '2')?.unrun).toEqual([{ name: WRONG, why: "the base cannot tell: the checkout was not given back after another attempt's tests ran in it: 1 of its paths still differ" }]);
  });

  // Committed with CRLF, then `* text eol=lf` added alone: every checkout of the base reads a file as changed from the start.
  it('runs every rival on a checkout that never reads clean, measured against its own first read', async () => {
    const crlf = async (repo: string): Promise<void> => {
      await commitFiles(repo, { 'w.txt': 'a\r\nb\r\n' }, 'crlf');
      writeFileSync(join(repo, '.gitattributes'), '* text eol=lf\n');
      sh(repo, 'add', '.gitattributes');
      sh(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'attributes');
    };
    const { repo, calls, runner, done } = await threeAttempts({ base: crlf });
    await crossRuns(repo, done, { runner });
    expect(calls.filter((c) => c.startsWith('base '))).toEqual([`base ${OLD}`, `base ${RIGHT}`, `base ${WRONG}`, `base ${NAMED}`]);
  });

  it('scores each attempt by the attempts, its own included, of which no counted case failed', async () => {
    const { repo, calls, runner, done } = await threeAttempts();
    expect(Object.fromEntries(await crossPassed(repo, done, { runner }))).toEqual({ '1': 3, '2': 2, '3': 3 });
    expect(calls).toHaveLength(13);
  });

  // An attempt that wrote tests lost to one that wrote none and passed them: it was never held to its own.
  it('ties an attempt that wrote tests with one that wrote none and passes them', async () => {
    const { repo, runner, done } = await threeAttempts();
    const quiet = { id: '4', branch: 'quiet', base: done[0]?.base ?? '' };
    expect(Object.fromEntries(await crossPassed(repo, [done[0] ?? quiet, quiet], { runner }))).toEqual({ '1': 1, '4': 1 });
  });
});
