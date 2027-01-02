// Was a refused check red before the task began? Asked of a real repo: the commit the task started from is checked out and
// the same check runs there.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ok } from '../core/result.js';
import { outputKey } from '../core/check-words.js';
import { fixtureRepo, gitSync, tempDir } from '../workers/fixture.js';
import { redSince } from '../core/red-since.js';
import { baseRedOn, type Runs } from './base-red.js';
import { bootHarness } from './fixture.js';
import { command, type Check } from './verify.js';

const red = (evidence: string, more: Partial<Check> = {}): Check => ({ name: 'test', ok: false, evidence, ...more });
const run = (...cases: readonly string[]): string => `${cases.map((c) => ` FAIL  ${c}`).join('\n')}\n Test Files  1 failed (1)\n      Tests  ${String(cases.length)} failed | 2 passed (${String(cases.length + 2)})`;
type Asking = { readonly repo: string; readonly ask: (check: Check) => ReturnType<ReturnType<typeof baseRedOn>>; readonly ran: string[] };
/** A task one commit past its base `start`, that commit writing `changed`; `says` answers each run made on the base. */
const taskOn = async (o: { readonly start: Readonly<Record<string, string>>; readonly changed: Readonly<Record<string, string>>; readonly mustPass?: readonly string[] }, says: (dir: string) => Check): Promise<Asking> => {
  const h = bootHarness(), repo = await fixtureRepo(o.start, 'the start');
  const base = gitSync(repo, ['rev-parse', 'HEAD']).trim();
  for (const [path, body] of Object.entries(o.changed)) {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), body);
  }
  gitSync(repo, ['add', '-A']);
  gitSync(repo, ['commit', '-q', '-m', 'the change']);
  h.store.addTaskFrom({ kind: 'delegated', ref: 't1' }, 'make the test pass\nDone when: test', 'implement', { mustPass: o.mustPass ?? [] });
  h.store.updateTask('1', { worktree: repo, base, repo });
  const ran: string[] = [];
  const runs: Runs = (dir) => ok((c) => { ran.push(c.run); return Promise.resolve(says(dir)); });
  return { repo, ask: (check) => baseRedOn(h.store, runs)('1', [check]), ran };
};
const declaring = (run: string): string => JSON.stringify({ checks: [{ name: 'test', run }] });
/** A task one commit past its base, whose `test` is declared there. */
const taskPast = (changed: string, says: (dir: string) => Check, mustPass: readonly string[] = []): Promise<Asking> =>
  taskOn({ start: { '.briefy.json': declaring('npx vitest run'), 'a.ts': 'one\n' }, changed: { [changed]: 'two\n' }, mustPass }, says);
const FAILS = run('a.test.ts > adds');

/** How many of the red cases were red there too: none where the base's run does not show it. Each run keyed as its folder
 *  printed it, as a run captured whole is (`verify.ts command`). */
const same = async (head: (dir: string) => string, base: (dir: string) => string): Promise<readonly number[]> => {
  const keyed = (said: string, dir: string): Check => red(said, { digest: outputKey(said, [dir]) });
  const t = await taskPast('a.ts', (dir) => keyed(base(dir), dir));
  return (await t.ask(keyed(head(t.repo), t.repo))).red.map((r) => r.tests);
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

  it('is the same whole output, its folder and clock apart, where a run names no case, and none where a run has no key', async () => {
    expect(await same((dir) => `ImportError: no module x in ${dir}/app.py\n2 failed in 1.2s`, (dir) => `ImportError: no module x in ${dir}/app.py\n2 failed in 9.8s`)).toHaveLength(1);
    expect(await same(() => 'ImportError: no module x\n3 failed in 1.2s', () => 'ImportError: no module x\n2 failed in 1.2s')).toEqual([]);
    // A capture cut short keeps no key: the same words are then not enough.
    expect(redSince(red('ImportError: no module x'), red('ImportError: no module x'))?.kind).toBe('unread');
  });

  it('is the same exit status too: the same words from a run that exited otherwise are not told apart, and said so', async () => {
    const keyed = (exit: number, dir: string): Check => red('ImportError: no module x', { exit, digest: outputKey('ImportError: no module x', [dir]) });
    const t = await taskPast('a.ts', (dir) => keyed(2, dir));
    const said = await t.ask(keyed(1, t.repo));
    expect(said.red).toEqual([]);
    expect(said.since).toEqual([{ name: 'test', since: { kind: 'unread', why: 'the two runs printed the same, but one exited with 1 and the other with 2', then: 'ImportError: no module x' } }]);
  });

  it('passes on what is new by name, and what failed there too', async () => {
    const t = await taskPast('a.ts', () => red(run('a.test.ts > adds')));
    expect((await t.ask(red(run('a.test.ts > adds', 'a.test.ts > takes')))).since).toEqual([{ name: 'test', since: { kind: 'new', new: ['a.test.ts > takes'], old: ['a.test.ts > adds'], by: 'names' } }]);
  });

  // The gate keeps the tail of a red run and the starting commit's run keeps it whole: compared as kept, one run of 40
  // lines never matched itself.
  it('is told in one form, whatever each run keeps to show: the same failing run in two folders, one behind a link', async () => {
    const real = await tempDir(), link = join(await tempDir(), 'link');
    symlinkSync(real, link);
    const failing = (failed: number): string => `pwd; pwd -P; for k in $(seq 1 40); do echo "ran case $k of the export in $$ ms"; done; echo "${String(failed)} failed"; exit 1`;
    const sh = (failed: number): { readonly file: string; readonly args: readonly string[] } => ({ file: '/bin/sh', args: ['-c', failing(failed)] });
    const gate = await command(await tempDir(), 'test', sh(2)), base = await command(link, 'test', sh(2), { whole: true });
    expect(gate.evidence.length).toBeLessThan(base.evidence.length);
    expect([gate.exit, base.exit]).toEqual([1, 1]);
    expect(redSince(gate, base)).toEqual({ kind: 'before', old: [], by: 'words' });
    expect(redSince(gate, await command(link, 'test', sh(3), { whole: true }))?.kind).toBe('unread');
  });
});

describe('the starting commit', () => {
  it('is never asked of a check that did not run: a program missing on both is no red the same way', async () => {
    const t = await taskPast('a.ts', () => red('could not start: sh: node: command not found', { notChecked: true }));
    expect([await t.ask(red('could not start: sh: node: command not found', { notChecked: true })), t.ran]).toEqual([{ branch: '', red: [], since: [] }, []]);
  });

  it('is asked of the failing files alone, and says the red was there', async () => {
    const t = await taskPast('a.ts', () => red(FAILS));
    expect(await t.ask(red(FAILS, { failing: ['a.test.ts'] }))).toEqual({ branch: 'main', red: [{ name: 'test', run: "npx vitest run 'a.test.ts'", tests: 1, by: 'names' }], since: [] });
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
    ['only its brief names is asked of the starting commit as any other is', [], [{ name: 'test', run: "npx vitest run 'a.test.ts'", tests: 1, by: 'names' }]],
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

// A check the task's branch declares itself, as `/checks` adds one: asked of the starting commit with the branch's command.
describe('a check the task declared itself', () => {
  const declared = (changed: Readonly<Record<string, string>>, says: (dir: string) => Check, run = 'npx vitest run'): Promise<Asking> =>
    taskOn({ start: { 'a.ts': 'one\n', 'a.test.ts': 'red\n' }, changed: { ...changed, '.briefy.json': declaring(run) } }, says);
  const failing = red(FAILS, { failing: ['a.test.ts'] });

  it('is run on the starting commit with the branch’s command, and a red the same there is set apart', async () => {
    const t = await declared({}, () => red(FAILS));
    expect(await t.ask(failing)).toEqual({ branch: 'main', red: [{ name: 'test', run: "npx vitest run 'a.test.ts'", tests: 1, by: 'names' }], since: [] });
    expect(t.ran).toEqual(["npx vitest run 'a.test.ts'"]);
  });

  it('green on the starting commit, the red is the task’s', async () => {
    const t = await declared({}, () => ({ name: 'test', ok: true, evidence: 'Tests  3 passed (3)' }));
    expect((await t.ask(failing)).red).toEqual([]);
  });

  it('whose failing test file the task changed is the task’s, and nothing is run', async () => {
    const t = await declared({ 'a.test.ts': 'changed\n' }, () => red(FAILS));
    expect([(await t.ask(failing)).red, t.ran]).toEqual([[], []]);
  });

  it('that needs a file only the branch has fails otherwise on the starting commit, and stays the task’s', async () => {
    const script = join('scripts', 'ci.sh');
    const t = await declared({ [script]: 'npx vitest run\n' }, (dir) => red(existsSync(join(dir, script)) ? FAILS : `sh: ${script}: No such file or directory`), `sh ${script}`);
    expect((await t.ask(red(FAILS))).red).toEqual([]);
    expect(t.ran).toEqual([`sh ${script}`]);
  });
});
