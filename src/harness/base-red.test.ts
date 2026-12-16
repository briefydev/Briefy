// Was a refused check red before the task began? Asked of a real repo: the commit the task started from is checked out and
// the same check runs there.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { fixtureRepo, gitSync } from '../workers/fixture.js';
import { baseRedOn, sameRed, type Runs } from './base-red.js';
import { bootHarness } from './fixture.js';
import type { Check } from './verify.js';

const red = (evidence: string, more: Partial<Check> = {}): Check => ({ name: 'test', ok: false, evidence, ...more });
const run = (...cases: readonly string[]): string => `${cases.map((c) => ` FAIL  ${c}`).join('\n')}\n Test Files  1 failed (1)\n      Tests  ${String(cases.length)} failed | 2 passed (${String(cases.length + 2)})`;
const same = (head: string, base: string): number | null => sameRed({ check: red(head), dir: '/work' }, { check: red(base), dir: '/base' });

describe('the same red', () => {
  it('is every failing case failing there too, and never a new one', () => {
    expect(same(run('a.test.ts > adds'), run('a.test.ts > adds', 'a.test.ts > takes'))).toBe(1);
    expect(same(run('a.test.ts > adds', 'a.test.ts > takes'), run('a.test.ts > adds'))).toBeNull();
  });

  it('is the same words, its folder and clock apart, where a run names no case', () => {
    expect(same('ImportError: no module x in /work/app.py\n2 failed in 1.2s', 'ImportError: no module x in /base/app.py\n2 failed in 9.8s')).not.toBeNull();
    expect(same('ImportError: no module x\n3 failed in 1.2s', 'ImportError: no module x\n2 failed in 1.2s')).toBeNull();
  });

  it('is never read from a green run', () => {
    expect(sameRed({ check: red('x'), dir: '/a' }, { check: { ...red('x'), ok: true }, dir: '/b' })).toBeNull();
  });
});

/** A task one commit past its base, whose `test` is declared; `says` answers each run made on the base. */
const taskPast = async (changed: string, says: (line: string) => Check): Promise<{ readonly ask: (check: Check) => ReturnType<ReturnType<typeof baseRedOn>>; readonly ran: string[] }> => {
  const h = bootHarness(), repo = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'npx vitest run' }] }), 'a.ts': 'one\n' }, 'the start');
  const base = gitSync(repo, ['rev-parse', 'HEAD']).trim();
  writeFileSync(join(repo, changed), 'two\n');
  gitSync(repo, ['add', '-A']);
  gitSync(repo, ['commit', '-q', '-m', 'the change']);
  h.store.ensureTask('1', 'change it', 'implement');
  h.store.updateTask('1', { worktree: repo, base, repo });
  const ran: string[] = [];
  const runs: Runs = () => ok((c) => { ran.push(c.run); return Promise.resolve(says(c.run)); });
  return { ask: (check) => baseRedOn(h.store, runs)('1', [check]), ran };
};
const FAILS = run('a.test.ts > adds');

describe('the starting commit', () => {
  it('is asked of the failing files alone, and says the red was there', async () => {
    const t = await taskPast('a.ts', () => red(FAILS));
    expect(await t.ask(red(FAILS, { failing: ['a.test.ts'] }))).toEqual({ branch: 'main', red: [{ name: 'test', tests: 1 }] });
    expect(t.ran).toHaveLength(1);
    expect(t.ran[0]).toContain('a.test.ts');
  });

  it('green there, the red is the task’s', async () => {
    const t = await taskPast('a.ts', () => ({ name: 'test', ok: true, evidence: 'Tests  1 passed (1)' }));
    expect((await t.ask(red(FAILS, { failing: ['a.test.ts'] }))).red).toEqual([]);
  });

  it('a failing test the task changed itself is the task’s, and nothing is run', async () => {
    const t = await taskPast('a.test.ts', () => red(FAILS));
    expect((await t.ask(red(FAILS, { failing: ['a.test.ts'] }))).red).toEqual([]);
    expect(t.ran).toEqual([]);
  });
});
