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
const taskPast = async (changed: string, says: (dir: string) => Check, brief = 'change it'): Promise<{ readonly repo: string; readonly ask: (check: Check) => ReturnType<ReturnType<typeof baseRedOn>>; readonly ran: string[] }> => {
  const h = bootHarness(), repo = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'npx vitest run' }] }), 'a.ts': 'one\n' }, 'the start');
  const base = gitSync(repo, ['rev-parse', 'HEAD']).trim();
  writeFileSync(join(repo, changed), 'two\n');
  gitSync(repo, ['add', '-A']);
  gitSync(repo, ['commit', '-q', '-m', 'the change']);
  h.store.ensureTask('1', brief, 'implement');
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

  // What the task was filed to turn green is the filer's own word, a Done when that is the declared check's name or its
  // command, whole: such a check is never set apart as red before the task, and one the words only mention is put to the judge.
  it.each([
    ['its name is the task’s to turn green, and nothing is run', 'make it pass\nDone when: test', []],
    ['its command is the task’s to turn green, and nothing is run', 'make it pass\nDone when: npx vitest run\nSpec:\nSize: small', []],
    ['neither is asked of the starting commit as any other is', 'make the test pass\nDone when: the test suite passes', [{ name: 'test', run: "npx vitest run 'a.test.ts'", tests: 1 }]],
  ] as const)('a check the task’s Done when names by %s', async (_what, brief, apart) => {
    const t = await taskPast('a.ts', () => red(FAILS), brief);
    expect((await t.ask(red(FAILS, { failing: ['a.test.ts'] }))).red).toEqual(apart);
    expect(t.ran).toHaveLength(apart.length);
  });

  it('a failing test the task changed itself is the task’s, and nothing is run', async () => {
    const t = await taskPast('a.test.ts', () => red(FAILS));
    expect((await t.ask(red(FAILS, { failing: ['a.test.ts'] }))).red).toEqual([]);
    expect(t.ran).toEqual([]);
  });
});
