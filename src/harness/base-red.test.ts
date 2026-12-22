// Was a refused check red before the task began? Asked of a real repo: the commit the task started from is checked out and
// the same check runs there.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { fixtureRepo, gitSync } from '../workers/fixture.js';
import { baseRedOn, type Runs } from './base-red.js';
import { bootHarness } from './fixture.js';
import type { Check } from './verify.js';

const red = (evidence: string, more: Partial<Check> = {}): Check => ({ name: 'test', ok: false, evidence, ...more });
const run = (...cases: readonly string[]): string => `${cases.map((c) => ` FAIL  ${c}`).join('\n')}\n Test Files  1 failed (1)\n      Tests  ${String(cases.length)} failed | 2 passed (${String(cases.length + 2)})`;
/** A task one commit past its base, whose `test` is declared; `says` answers each run made on the base. */
const taskPast = async (changed: string, says: (dir: string) => Check, mustPass: readonly string[] = []): Promise<{ readonly repo: string; readonly ask: (check: Check) => ReturnType<ReturnType<typeof baseRedOn>>; readonly ran: string[] }> => {
  const h = bootHarness(), repo = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'npx vitest run' }] }), 'a.ts': 'one\n' }, 'the start');
  const base = gitSync(repo, ['rev-parse', 'HEAD']).trim();
  writeFileSync(join(repo, changed), 'two\n');
  gitSync(repo, ['add', '-A']);
  gitSync(repo, ['commit', '-q', '-m', 'the change']);
  h.store.addTaskFrom({ kind: 'delegated', ref: 't1' }, 'make the test pass\nDone when: test', 'implement', { mustPass });
  h.store.updateTask('1', { worktree: repo, base, repo });
  const ran: string[] = [];
  const runs: Runs = (dir) => ok((c) => { ran.push(c.run); return Promise.resolve(says(dir)); });
  return { repo, ask: (check) => baseRedOn(h.store, runs)('1', [check]), ran };
};
const FAILS = run('a.test.ts > adds');

/** How many of the red cases were red there too: none where the base's run does not show it. */
const same = async (head: (dir: string) => string, base: (dir: string) => string): Promise<readonly number[]> => {
  const t = await taskPast('a.ts', (dir) => red(base(dir)));
  return (await t.ask(red(head(t.repo)))).red.map((r) => r.tests);
};

describe('the same red', () => {
  it('is every failing case failing there too, and never a new one', async () => {
    expect(await same(() => run('a.test.ts > adds'), () => run('a.test.ts > adds', 'a.test.ts > takes'))).toEqual([1]);
    expect(await same(() => run('a.test.ts > adds', 'a.test.ts > takes'), () => run('a.test.ts > adds'))).toEqual([]);
  });

  it('is told by the cases a run named, where the tail kept of it no longer holds them', async () => {
    const t = await taskPast('a.ts', () => red(run('a.test.ts > adds')));
    const tail = (cases: readonly string[]): Check => red('Tests  1 failed | 2 passed (3)', { failedCases: cases });
    expect((await t.ask(tail(['a.test.ts > adds']))).red).toHaveLength(1);
    expect((await t.ask(tail(['a.test.ts > takes']))).red).toEqual([]);
  });

  it('is the same words, its folder and clock apart, where a run names no case', async () => {
    expect(await same((dir) => `ImportError: no module x in ${dir}/app.py\n2 failed in 1.2s`, (dir) => `ImportError: no module x in ${dir}/app.py\n2 failed in 9.8s`)).toHaveLength(1);
    expect(await same(() => 'ImportError: no module x\n3 failed in 1.2s', () => 'ImportError: no module x\n2 failed in 1.2s')).toEqual([]);
  });
});

describe('the starting commit', () => {
  it('is asked of the failing files alone, and says the red was there', async () => {
    const t = await taskPast('a.ts', () => red(FAILS));
    expect(await t.ask(red(FAILS, { failing: ['a.test.ts'] }))).toEqual({ branch: 'main', red: [{ name: 'test', run: "npx vitest run 'a.test.ts'", tests: 1 }] });
    expect(t.ran).toHaveLength(1);
    expect(t.ran[0]).toContain('a.test.ts');
  });

  it('green there, the red is the task’s', async () => {
    const t = await taskPast('a.ts', () => ({ name: 'test', ok: true, evidence: 'Tests  1 passed (1)' }));
    expect((await t.ask(red(FAILS, { failing: ['a.test.ts'] }))).red).toEqual([]);
  });

  // What the task was filed to turn green is kept with its row: such a check is never set apart as red before the task,
  // and one its brief only names is put to the judge.
  it.each([
    ['the task was filed to turn green is the task’s, and nothing is run', ['test'], []],
    ['only its brief names is asked of the starting commit as any other is', [], [{ name: 'test', run: "npx vitest run 'a.test.ts'", tests: 1 }]],
  ] as const)('a check %s', async (_what, mustPass, apart) => {
    const t = await taskPast('a.ts', () => red(FAILS), mustPass);
    expect((await t.ask(red(FAILS, { failing: ['a.test.ts'] }))).red).toEqual(apart);
    expect(t.ran).toHaveLength(apart.length);
  });

  it('a failing test the task changed itself is the task’s, and nothing is run', async () => {
    const t = await taskPast('a.test.ts', () => red(FAILS));
    expect((await t.ask(red(FAILS, { failing: ['a.test.ts'] }))).red).toEqual([]);
    expect(t.ran).toEqual([]);
  });
});
