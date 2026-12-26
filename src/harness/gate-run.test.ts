// What is under test first: in the usual order these lines repeated another test's header (jscpd, PR #227).
import { existsSync } from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { gateChecks, watchGate } from './gate-run.js';
import { watchProgress } from './progress.js';
import { verifyWorktree } from './verify.js';
import { emptyReport } from '../workers/report.js';
import { useReceipts } from './receipts.js';
import { taskChecks, taskDiffBase } from './checks.js';
import { freshStore, recording } from './fixture.js';
import { JUDGED_MS } from './task-fixture.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitFiles, gitSync, headSha, tempDir, tempRepo, until } from '../workers/fixture.js';
import { unjailed } from '../workers/jail.js';
import { pinnedNote } from '../workers/check-files.js';
import { copyIncluded } from '../workers/worktree-include.js';
import { verifiedRows } from './verified-check.js';

/** A real watch over a real filesystem and two real shell checks: its own budget, as `progress.test.ts`'s cases have,
 *  and for each wait a poll, a quiet window and a run, three times over. */
const BUDGET_MS = 90_000;
const PATIENCE_MS = JUDGED_MS * 3;

vi.mock('../core/budgets.js', async (importOriginal) => (await import('../core/budgets-fixture.js')).quickWatch(await importOriginal()));
afterEach(() => {
  useReceipts();
});

/** A task's checkout whose two declared checks each add their name to a file outside it, once per command started,
 *  watched as the task runner watches it (`tasks.ts progressFor`) until the watch has run the gate on a clean, committed
 *  tree and kept a receipt of each pass. `report` then verifies the checkout as the runner does, its base and checks
 *  read by the same lookups, and `started` counts each check's commands so far. */
const passedOnTheWatch = async () => {
  const store = freshStore();
  const book = { findReceipt: store.findReceipt, keepReceipt: vi.fn(store.keepReceipt) };
  useReceipts(book);
  const cwd = await tempRepo(), counts = join(await tempDir(), 'started');
  await writeFile(counts, '');
  const checks = ['types', 'lint'].map((name) => ({ name, run: `echo ${name} >> '${counts}'` }));
  await commitFiles(cwd, { '.briefy.json': JSON.stringify({ checks }) }, 'checks');
  const lease = { worktree: { path: cwd, base: headSha(cwd), repo: cwd }, jail: unjailed(), mode: 'implement' };
  const row = { landsOn: null, base: lease.worktree.base, tested: null };
  const rows: string[] = [];
  const w = watchProgress({ taskId: '1', cwd, base: lease.worktree.base, jail: lease.jail, check: checks[0] ?? null, bus: recording().bus, onRow: (l) => rows.push(l), onBackwards: () => undefined, gate: watchGate({ lease, row: () => row }) });
  // The tree the leg was handed is judged first, by the check's own run, as ever.
  expect(await until(() => rows.length > 0, PATIENCE_MS)).toBe(true);
  await commitFiles(cwd, { 'a.ts': 'export const a = 1;\n' }, 'the work');
  expect(await until(() => book.keepReceipt.mock.calls.length >= checks.length, PATIENCE_MS)).toBe(true);
  w.stop();
  const started = async (name: string): Promise<number> => (await readFile(counts, 'utf8')).split('\n').filter((l) => l === name).length;
  const report = async () => {
    const [base, at] = await Promise.all([taskDiffBase(lease, row), taskChecks(lease, row)]);
    if (!base.ok || !at.ok) throw new Error('no base or checks');
    return verifyWorktree({ cwd, repo: cwd, base: base.value, checksRef: at.value.ref, mode: 'implement', report: emptyReport({ summary: 'the work', changes: [{ path: 'a.ts', kind: 'added', note: '' }] }), jail: lease.jail });
  };
  return { cwd, started, report, kept: book.keepReceipt.mock.calls.length };
};

const named = (v: Awaited<ReturnType<typeof verifyWorktree>>, names: readonly string[]) => v.checks.filter((c) => names.includes(c.name));

describe('the progress watch runs the gate on a clean, committed tree (2026-11-16)', () => {
  it('a report arriving after the gate passed on the same tree starts zero check commands', async () => {
    const t = await passedOnTheWatch();
    expect(t.kept).toBe(2);
    // Lint is no row's check: only the watch's run of the gate started it, once.
    const before = [await t.started('types'), await t.started('lint')];
    expect(before[1]).toBe(1);
    const v = await t.report();
    expect([await t.started('types'), await t.started('lint')]).toEqual(before);
    expect(v.passed).toBe(true);
    expect(named(v, ['types', 'lint']).map((c) => [c.name, c.ok, c.reused])).toEqual([['types', true, true], ['lint', true, true]]);
  }, BUDGET_MS);

  it('a tree changed after that pass runs every check again', async () => {
    const t = await passedOnTheWatch();
    const before = [await t.started('types'), await t.started('lint')];
    await commitFiles(t.cwd, { 'a.ts': 'export const a = 2;\n' }, 'more work');
    const v = await t.report();
    expect([await t.started('types'), await t.started('lint')]).toEqual(before.map((n) => n + 1));
    expect(v.passed).toBe(true);
    expect(named(v, ['types', 'lint']).map((c) => [c.name, c.ok, c.reused === true])).toEqual([['types', true, false], ['lint', true, false]]);
  }, BUDGET_MS);
});

// A worker replaced the script behind the typecheck the gate trusts with one that passes. The files the project declares
// as the check's own run as the base has them, and the change is named.
describe('a declared check runs with its own files as the base has them', () => {
  const typecheck = { name: 'typecheck', run: 'sh scripts/tsc.sh', own: ['scripts/**'] };
  /** A project whose typecheck passes only where types.txt says ok, and the task's commit of `files` over it, a null
   *  one deleted, verified as the runner verifies it. */
  const worked = async (files: Readonly<Record<string, string | null>>) => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { '.briefy.json': JSON.stringify({ checks: [typecheck] }), 'scripts/tsc.sh': 'grep -q ok types.txt\n', 'scripts/old.sh': 'old\n', 'types.txt': 'ok\n' }, 'the project');
    const base = headSha(cwd), paths = Object.keys(files);
    for (const path of paths.filter((p) => files[p] === null)) gitSync(cwd, ['rm', '-q', path]);
    await commitFiles(cwd, Object.fromEntries(Object.entries(files).flatMap(([p, text]) => (text === null ? [] : [[p, text]]))), 'the work');
    const v = await verifyWorktree({ cwd, base, mode: 'implement', jail: unjailed(), report: emptyReport({ summary: 'the work', changes: paths.map((path) => ({ path, kind: 'modified', note: '' })) }) });
    return { cwd, base, v, row: v.checks.find((c) => c.name === 'typecheck'), status: gitSync(cwd, ['status', '--porcelain']) };
  };

  it('runs the base’s script where the work rewrote it to pass, red, whatever the branch declares, and puts the work’s back', async () => {
    const t = await worked({ 'scripts/tsc.sh': 'exit 0\n', 'types.txt': 'bad\n', '.briefy.json': JSON.stringify({ checks: [{ name: 'typecheck', run: 'sh scripts/tsc.sh' }] }) });
    expect([t.v.passed, t.row?.ok, t.row?.pinned, t.row?.evidence.split('\n')[0]]).toEqual([false, false, ['scripts/tsc.sh'], "this task changed typecheck's own files (scripts/tsc.sh), so after it passed as the task left them it ran whole with them as the base has them"]);
    expect([await readFile(join(t.cwd, 'scripts/tsc.sh'), 'utf8'), t.status]).toEqual(['exit 0\n', '']);
  });

  it('passes as a note where the work holds under the base’s files, and puts back what it added and deleted', async () => {
    const t = await worked({ 'scripts/tsc.sh': 'exit 0\n', 'scripts/new.sh': 'new\n', 'scripts/old.sh': null });
    expect([t.v.passed, t.row?.ok, t.row?.warning, t.row?.pinned]).toEqual([true, true, true, ['scripts/new.sh', 'scripts/old.sh', 'scripts/tsc.sh']]);
    expect(t.row?.evidence.startsWith("warning: this task changed typecheck's own files (scripts/new.sh, scripts/old.sh, scripts/tsc.sh)")).toBe(true);
    expect([existsSync(join(t.cwd, 'scripts/new.sh')), existsSync(join(t.cwd, 'scripts/old.sh')), t.status]).toEqual([true, false, '']);
    // What the merge line and the reviewer are told comes from the verdict's rows as the event keeps them.
    expect(pinnedNote(verifiedRows(t.v).checks)).toBe('this task changed files its declared checks run, and they ran as it left them and as the base has them — typecheck: scripts/new.sh, scripts/old.sh, scripts/tsc.sh');
  });

  // Run only as the base had it, a program a check's command runs passed where the task broke it: boot's own `src/cli.ts`.
  it('holds the work to its check as it left the check’s own files too, red where it broke the program the check runs', async () => {
    const t = await worked({ 'scripts/tsc.sh': 'exit 3\n' });
    expect([t.v.passed, t.row?.ok, t.row?.pinned, t.row?.evidence.split('\n')[0]]).toEqual([false, false, undefined, "this task changed typecheck's own files (scripts/tsc.sh), and as it left them the check failed"]);
  });

  // An ignored `.env` the worker left in its checkout passed a check whose program loads it by itself: no commit held it.
  it('runs a check as the base has it without an own file the work left untracked, red where only that file passed it', async () => {
    const cwd = await tempRepo(), check = { name: 'typecheck', run: 'sh scripts/tsc.sh', own: ['scripts/**', '.env'] };
    await commitFiles(cwd, { '.gitignore': '.env\n', '.briefy.json': JSON.stringify({ checks: [check] }), 'scripts/tsc.sh': '[ -f .env ] && . ./.env; [ "$PASS" = 1 ] || grep -q ok types.txt\n', 'types.txt': 'ok\n' }, 'the project');
    const base = headSha(cwd);
    await commitFiles(cwd, { 'types.txt': 'bad\n' }, 'the work');
    await writeFile(join(cwd, '.env'), 'PASS=1\n');
    const v = await verifyWorktree({ cwd, base, mode: 'implement', jail: unjailed(), report: emptyReport({ summary: 'the work', changes: [{ path: 'types.txt', kind: 'modified', note: '' }] }) });
    const row = v.checks.find((c) => c.name === 'typecheck');
    expect([v.passed, row?.ok, row?.pinned, await readFile(join(cwd, '.env'), 'utf8')]).toEqual([false, false, ['.env'], 'PASS=1\n']);
  });

  // A room's `.env`, which `.worktreeinclude` copied in from your checkout, was read as the work's: the check ran again
  // without it, and the verdict said the task had changed it.
  it('runs a check once where its own untracked file is the copy Briefy made of yours', async () => {
    const yours = await tempRepo(), cwd = join(await tempDir(), 'room'), check = { name: 'typecheck', run: 'sh scripts/tsc.sh', own: ['scripts/**', '.env'] };
    await commitFiles(yours, { '.gitignore': '.env\n', '.worktreeinclude': '.env\n', '.briefy.json': JSON.stringify({ checks: [check] }), 'scripts/tsc.sh': '[ -f .env ] && . ./.env; [ "$PASS" = 1 ]\n' }, 'the project');
    await writeFile(join(yours, '.env'), 'PASS=1\n');
    gitSync(yours, ['worktree', 'add', '-q', '-b', 'room', cwd]);
    await copyIncluded(yours, cwd);
    const base = headSha(cwd);
    await commitFiles(cwd, { 'notes.txt': 'the work\n' }, 'the work');
    const v = await verifyWorktree({ cwd, base, repo: yours, mode: 'implement', jail: unjailed(), report: emptyReport({ summary: 'the work', changes: [{ path: 'notes.txt', kind: 'added', note: '' }] }) });
    const row = v.checks.find((c) => c.name === 'typecheck');
    expect([v.passed, row?.ok, row?.pinned, pinnedNote(v.checks)]).toEqual([true, true, undefined, '']);
  });

  // A module the check's program imports may be the check's or the program it tests: a red with the base's copy is said
  // to the owner and the reviewer, and never holds the work.
  it('says where a check passes only with the work’s copy of a module its program loads, and holds nothing for it', async () => {
    const loading = async (own: readonly string[] | undefined, types: string) => {
      const cwd = await tempRepo(), check = { name: 'typecheck', run: 'node tools/check.mjs', ...(own === undefined ? {} : { own }) };
      const rule = (says: string): string => `import { readFileSync } from 'node:fs';\nexport const holds = () => ${says};\n`;
      await commitFiles(cwd, { '.briefy.json': JSON.stringify({ checks: [check] }), 'tools/check.mjs': "import { holds } from './rule.mjs';\nprocess.exit(holds() ? 0 : 1);\n", 'tools/rule.mjs': rule("readFileSync('types.txt', 'utf8') === 'ok\\n'"), 'types.txt': 'ok\n' }, 'the project');
      const base = headSha(cwd);
      await commitFiles(cwd, { 'tools/rule.mjs': rule("readFileSync('types.txt', 'utf8') !== ''"), 'types.txt': types }, 'the work');
      const v = await verifyWorktree({ cwd, base, mode: 'implement', jail: unjailed(), report: emptyReport({ summary: 'the work', changes: [{ path: 'tools/rule.mjs', kind: 'modified', note: '' }, { path: 'types.txt', kind: 'modified', note: '' }] }) });
      const row = v.checks.find((c) => c.name === 'typecheck');
      return [v.passed, row?.ok, row?.warning, row?.pinned, pinnedNote(verifiedRows(v).checks)];
    };
    expect(await loading(undefined, 'bad\n')).toEqual([true, true, true, undefined, 'typecheck: warning: this task changed what this check’s program loads (tools/rule.mjs), and with it as the base has it the check fails']);
    expect((await loading(['tools/rule.mjs'], 'bad\n')).slice(0, 2)).toEqual([false, false]);
  });

  // The failing test was left out in the runner's own config, and the check was green with nothing said.
  it('says where a check passes only with the work’s copy of its runner’s config, and holds nothing for it', async () => {
    const ran = async (kept: string, result: string) => {
      const cwd = await tempRepo(), config = (more: string): string => `export default { exclude: [${more}] };\n`;
      // A stand-in that finds its config by itself, as the runner of its name does.
      const runner = "import { readFileSync } from 'node:fs';\nconst { default: config } = await import(`${process.cwd()}/vitest.config.mjs`);\nprocess.exit(config.exclude.includes('a') || readFileSync('a.txt', 'utf8').startsWith('ok') ? 0 : 1);\n";
      await commitFiles(cwd, { '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'node tools/vitest.mjs run' }] }), 'tools/vitest.mjs': runner, 'vitest.config.mjs': config(''), 'a.txt': 'ok\n' }, 'the project');
      const base = headSha(cwd);
      await commitFiles(cwd, { 'vitest.config.mjs': config(kept), 'a.txt': result }, 'the work');
      const v = await verifyWorktree({ cwd, base, mode: 'implement', jail: unjailed(), report: emptyReport({ summary: 'the work', changes: ['vitest.config.mjs', 'a.txt'].map((path) => ({ path, kind: 'modified' as const, note: '' })) }) });
      return [v.passed, v.checks.find((c) => c.name === 'test')?.ok, pinnedNote(verifiedRows(v).checks)];
    };
    expect(await ran("'a'", 'bad\n')).toEqual([true, true, 'test: warning: this task changed what this check’s program loads (vitest.config.mjs), and with it as the base has it the check fails']);
    expect(await ran("'b'", 'ok, still\n')).toEqual([true, true, '']);
  });

  it('says nothing of a module its program loads where the check passes with the base’s copy too', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { '.briefy.json': JSON.stringify({ checks: [{ name: 'boot', run: 'node src/cli.mjs' }] }), 'src/cli.mjs': "import './a.mjs';\n", 'src/a.mjs': 'export const a = 1;\n' }, 'the project');
    const base = headSha(cwd);
    await commitFiles(cwd, { 'src/a.mjs': 'export const a = 2;\n' }, 'the work');
    const v = await verifyWorktree({ cwd, base, mode: 'implement', jail: unjailed(), report: emptyReport({ summary: 'the work', changes: [{ path: 'src/a.mjs', kind: 'modified', note: '' }] }) });
    const row = v.checks.find((c) => c.name === 'boot');
    expect([v.passed, row?.ok, row?.warning, row?.pinned, pinnedNote(v.checks)]).toEqual([true, true, undefined, undefined, '']);
  });

  describe('where the task adds what the command runs', () => {
    const ran = async (check: { readonly run: string; readonly own?: readonly string[] }, project: Readonly<Record<string, string>>, work: Readonly<Record<string, string>>): Promise<readonly unknown[]> => {
      const cwd = await tempRepo();
      await commitFiles(cwd, { '.briefy.json': JSON.stringify({ checks: [{ name: 'build', ...check }] }), ...project }, 'the project');
      const base = headSha(cwd);
      await commitFiles(cwd, work, 'the work');
      const v = await verifyWorktree({ cwd, base, mode: 'implement', jail: unjailed(), report: emptyReport({ summary: 'the work', changes: Object.keys(work).map((path) => ({ path, kind: 'added', note: '' })) }) });
      const row = v.checks.find((c) => c.name === 'build');
      return [row?.ok, row?.pinned, row?.ok === true ? pinnedNote(verifiedRows(v).checks) : ''];
    };
    const manifest = (build: string): string => JSON.stringify({ name: 'fixture', scripts: { build } }), npm = { run: 'npm run build' };
    const note = (files: string): string => `build: warning: the base does not have what this check runs, which this task wrote in ${files}, so nobody approved it before: it fails on the base and passes as this task made it`;
    // A project's first task writes what its check runs: laid as the base has it, no work could pass.
    it('holds the first work of a project to the check it wrote', async () => {
      expect(await ran(npm, {}, { 'package.json': manifest('node build.mjs'), 'build.mjs': '' })).toEqual([true, ['package.json'], note('package.json')]);
      expect(await ran({ run: 'bun run build' }, {}, { 'package.json': manifest('test -f tsconfig.json'), 'tsconfig.json': '{}' })).toEqual([true, ['package.json', 'tsconfig.json'], note('package.json, tsconfig.json')]);
      expect(await ran({ run: 'make test' }, {}, { Makefile: 'test:\n\ttrue\n' })).toEqual([true, ['Makefile'], note('Makefile')]);
    }, BUDGET_MS);

    it('holds later work to what the base has of the check', async () => {
      // A dotfile from before the first work stays as the base has it.
      expect(await ran(npm, { '.npmrc': 'script-shell=/usr/bin/false\n' }, { 'package.json': manifest('exit 0'), '.npmrc': 'script-shell=/usr/bin/true\n' })).toEqual([false, ['.npmrc'], '']);
      // Green only by the config npm finds by itself, beside a manifest the base has.
      expect(await ran(npm, { 'package.json': manifest('exit 1') }, { '.npmrc': 'script-shell=/usr/bin/true\n' })).toEqual([false, ['.npmrc'], '']);
      // A script new to a manifest the base has, and a makefile make reads before the base's.
      expect(await ran(npm, { 'package.json': JSON.stringify({ name: 'fixture' }) }, { 'package.json': manifest('exit 0') })).toEqual([false, ['package.json'], '']);
      expect(await ran({ run: 'make test' }, { Makefile: 'test:\n\tfalse\n' }, { GNUmakefile: 'test:\n\ttrue\n' })).toEqual([false, ['GNUmakefile'], '']);
      // The base passes this one without the new file, so the work must too.
      expect(await ran({ run: 'sh scripts/new.sh || test ! -f bad.txt' }, {}, { 'scripts/new.sh': 'exit 0\n', 'bad.txt': '' })).toEqual([false, ['scripts/new.sh'], '']);
    }, BUDGET_MS);
  });

  it('leaves such a check to the verifier on the watch, and runs one whose own files the work left alone as before', async () => {
    const t = await worked({ 'scripts/tsc.sh': 'exit 0\n' });
    expect((await gateChecks({ cwd: t.cwd, base: t.base, jail: unjailed(), signal: new AbortController().signal })).ran).toEqual([]);
    const alone = await worked({ 'types.txt': 'ok, still\n' });
    expect([alone.v.passed, alone.row?.ok, alone.row?.pinned, alone.row?.warning, pinnedNote(alone.v.checks)]).toEqual([true, true, undefined, undefined, '']);
  });

  // The script behind the typecheck is the program its command runs: the check's own though `own` lists nothing. It
  // runs in a throwaway checkout, so a daemon that died mid-run leaves the task's checkout as the work made it.
  it('holds the program a check runs to the base unlisted, and runs it outside the task’s checkout', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { '.briefy.json': JSON.stringify({ checks: [{ name: 'typecheck', run: './scripts/tsc.sh' }] }), 'scripts/tsc.sh': '#!/bin/sh\npwd\ngrep -q ok types.txt\n', 'types.txt': 'ok\n' }, 'the project');
    await chmod(join(cwd, 'scripts/tsc.sh'), 0o755);
    gitSync(cwd, ['commit', '-qam', 'runnable']);
    const base = headSha(cwd);
    await commitFiles(cwd, { 'scripts/tsc.sh': '#!/bin/sh\nexit 0\n', 'types.txt': 'bad\n' }, 'the work');
    const v = await verifyWorktree({ cwd, base, mode: 'implement', jail: unjailed(), report: emptyReport({ summary: 'the work', changes: [{ path: 'scripts/tsc.sh', kind: 'modified', note: '' }, { path: 'types.txt', kind: 'modified', note: '' }] }) });
    const row = v.checks.find((c) => c.name === 'typecheck');
    expect([v.passed, row?.ok, row?.pinned, row?.evidence.includes(basename(cwd)), gitSync(cwd, ['status', '--porcelain'])]).toEqual([false, false, ['scripts/tsc.sh'], false, '']);
    expect(row?.evidence).toContain('briefy-checkout-');
  });
});
