import { describe, expect, it } from 'vitest';
import { ownChangedEach, ownOf, pinnedCheck, pinnedNote } from './check-files.js';
import { commitFiles, gitSync, headSha, tempDir, tempRepo } from './fixture.js';
import { err, ok } from '../core/result.js';
import { DECLARATION, declarationOf } from '../core/prefer.js';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

type Row = { readonly name: string; readonly ok: boolean; readonly evidence: string };
/** A detached checkout of `sha` beside `cwd`, removed by its `drop`, as the gate cuts one (`harness/throwaway.ts`). */
const cutBeside = (cwd: string) => async (sha: string) => {
  const dir = join(await tempDir(), 'app');
  gitSync(cwd, ['worktree', 'add', '-q', '--detach', dir, sha]);
  return ok({ dir, drop: () => { gitSync(cwd, ['worktree', 'remove', '--force', dir]); return Promise.resolve(); } });
};

describe('a check’s own files', () => {
  it('are the changed paths its globs name, as covers reads them', () => {
    expect(ownOf({ run: 'npm test', own: ['scripts/**', 'tsconfig.json', 'spec/*.lean'] }, ['scripts/tsc.sh', 'scripts/ci/lint.sh', 'tsconfig.json', 'spec/a.lean', 'spec/deep/b.lean', 'src/a.ts'])).toEqual(['scripts/tsc.sh', 'scripts/ci/lint.sh', 'tsconfig.json', 'spec/a.lean']);
    expect(ownOf({ run: 'npm test' }, ['scripts/tsc.sh'])).toEqual([]);
    expect([ownOf({ run: 'npm test', own: ['x'] }, null), ownOf({ run: 'tsc --noEmit' }, null)]).toEqual([null, []]);
  });

  // A worker replaced scripts/tsc.sh, the script behind a typecheck whose `own` named nothing: the file a command runs,
  // where the shell reads its program as one or a runtime is given it, is the check's own without being listed.
  it('hold the files a command line runs, and none it only reads', () => {
    const touched = ['scripts/tsc.sh', 'scripts/check.sh', 'tools/lint.sh', 'tools/x.mjs', 'src/a.ts', 'tsc', 'package.json', 'x.sh'];
    expect([
      ownOf({ run: 'scripts/tsc.sh --noEmit' }, touched), ownOf({ run: './scripts/check.sh' }, touched),
      ownOf({ run: 'npm test', full: 'tools/lint.sh --all' }, touched),
      ...['sh scripts/tsc.sh', 'node tools/x.mjs src/a.ts', 'bun run tools/x.mjs', 'tsc --noEmit && ./scripts/check.sh', 'FOO=1 scripts/tsc.sh'].map((run) => ownOf({ run }, touched)),
      ...['node --test tools/x.mjs', 'npm run tsc', 'tsc --noEmit', 'eslint src/a.ts', '"scripts/tsc.sh"', '/usr/bin/env x.sh', '../x.sh'].map((run) => ownOf({ run }, touched)),
    ]).toEqual([['scripts/tsc.sh'], ['scripts/check.sh'], ['tools/lint.sh'], ['scripts/tsc.sh'], ['tools/x.mjs'], ['tools/x.mjs'], ['scripts/check.sh'], ['scripts/tsc.sh'], [], [], [], [], [], [], []]);
  });

  // Behind a runtime's flag, an assignment or `env`, the file a command runs was read as no file at all.
  it('hold the file a command runs behind flags, assignments and wrappers, and none after a flag that runs no file', () => {
    const owns = (run: string): readonly string[] | null => ownOf({ run }, ['tools/pre.mjs', 'tools/x.mjs', 'tools/arg.json', 'x.sh']);
    expect(['node --import tools/pre.mjs tools/x.mjs tools/arg.json', 'node --import=tools/pre.mjs tools/x.mjs', 'sh -e x.sh', 'bash -eu x.sh', 'FOO=1 BAR=2 node tools/x.mjs', 'env -i FOO=1 node tools/x.mjs', 'cross-env FOO=1 sh x.sh', 'nice -n 5 bun run tools/x.mjs'].map(owns))
      .toEqual([['tools/pre.mjs', 'tools/x.mjs'], ['tools/pre.mjs', 'tools/x.mjs'], ['x.sh'], ['x.sh'], ['tools/x.mjs'], ['tools/x.mjs'], ['x.sh'], ['tools/x.mjs']]);
    expect(['node -e tools/x.mjs', 'node --test tools/x.mjs', 'sh -c x.sh', 'sh -ec x.sh', 'python3 -m tools.x', 'bun --eval=x tools/x.mjs'].map(owns)).toEqual([[], [], [], [], [], []]);
  });

  // An npm check passed with a `.npmrc` the work added, and a bun one with its `bunfig.toml`: config the runner reads by
  // itself from where it runs, which no command names.
  it('hold the config a runner or runtime the command runs reads by itself, and none another tool reads', () => {
    const touched = ['.npmrc', 'bunfig.toml', '.env', '.env.test', 'deno.json', 'deno.jsonc', 'sub/.npmrc', 'sub/bunfig.toml'];
    expect(['npm run -s lint', 'CI=1 npx eslint src', 'bun x.ts', 'env FOO=1 bun run lint', 'deno run x.ts', 'eslint .', 'node x.mjs'].map((run) => ownOf({ run }, touched)))
      .toEqual([['.npmrc'], ['.npmrc'], ['bunfig.toml', '.env', '.env.test'], ['bunfig.toml', '.env', '.env.test'], ['deno.json', 'deno.jsonc'], [], []]);
  });

  // This repo's checks named no own files: its check scripts, what its package scripts run and its tools' config were the work's.
  it('hold this repo’s check scripts, what its package scripts run and the config its tools find', async () => {
    const read = (path: string): Promise<string> => readFile(new URL(`../../${path}`, import.meta.url), 'utf8'), cwd = await tempRepo();
    await commitFiles(cwd, { 'package.json': await read('package.json') }, 'the manifest');
    const touched = ['.npmrc', 'bunfig.toml', '.env.local', 'scripts/tsc.sh', 'scripts/near.mts', 'scripts/import-boundary.mts', 'scripts/vitest-start-reporter.js', 'src/test-near.ts', 'vitest.config.ts', 'eslint.config.js', 'tsconfig.json', 'src/a.ts', 'src/cli.ts'];
    const checks = declarationOf(await read(DECLARATION))?.checks ?? [];
    const each = await ownChangedEach(checks, { cwd, from: 'HEAD', to: () => Promise.resolve('HEAD') }, () => Promise.resolve(touched));
    const of = (name: string): readonly string[] | null | undefined => [...each].find(([c]) => c.name === name)?.[1];
    expect(['test', 'lint', 'typecheck', 'boot', 'dup', 'skills'].map(of)).toEqual([
      ['.npmrc', 'bunfig.toml', '.env.local', 'scripts/near.mts', 'scripts/vitest-start-reporter.js', 'src/test-near.ts', 'vitest.config.ts'],
      ['.npmrc', 'bunfig.toml', '.env.local', 'scripts/near.mts', 'scripts/import-boundary.mts', 'src/test-near.ts', 'eslint.config.js', 'tsconfig.json'],
      ['.npmrc', 'scripts/tsc.sh', 'tsconfig.json'],
      // The program boot runs is its own file too: a task that changes it meets boot as it left it as well (`pinnedCheck`).
      ['bunfig.toml', '.env.local', 'src/cli.ts'],
      ['.npmrc'],
      ['.npmrc'],
    ]);
  });

  // A check that runs a package script names no file, and was held only through what `own` listed.
  it('hold what a package script runs: the files its definitions run, and the manifest where the work changed one', async () => {
    const cwd = await tempRepo();
    const manifest = (scripts: Record<string, string>, description = ''): string => JSON.stringify({ name: 'fixture', description, scripts });
    // The source a definition hands its tool stays the work's: the check is there to read it.
    const scripts = { typecheck: 'sh scripts/tsc.sh && npm run lint', lint: 'node tools/lint.mjs src/a.ts', pretypecheck: 'node tools/pre.mjs', build: 'node tools/build.mjs' };
    await commitFiles(cwd, { 'package.json': manifest(scripts), 'scripts/tsc.sh': 'tsc\n', 'tools/lint.mjs': '', 'tools/pre.mjs': '', 'tools/build.mjs': '' }, 'the project');
    const base = headSha(cwd);
    const work = ['package.json', 'scripts/tsc.sh', 'tools/lint.mjs', 'tools/pre.mjs', 'tools/build.mjs', 'src/a.ts'];
    const checks = [{ run: 'npm run -s typecheck' }, { run: 'bun run lint' }, { run: 'npm test' }, { run: 'tsc --noEmit' }, { run: 'bun lint' }, { run: 'bun run --parallel lint build' }, { run: 'npm run -w pkg lint' }, { run: 'cross-env CI=1 npm run lint' }];
    let asked = 0;
    const owned = async (): Promise<readonly (readonly string[] | null | undefined)[]> => {
      const each = await ownChangedEach(checks, { cwd, from: base, to: () => Promise.resolve('HEAD') }, () => { asked += 1; return Promise.resolve(work); });
      return checks.map((c) => each.get(c));
    };
    await commitFiles(cwd, { 'package.json': manifest(scripts, 'a description') }, 'a change no script reads');
    expect(await owned()).toEqual([['scripts/tsc.sh', 'tools/lint.mjs', 'tools/pre.mjs'], ['tools/lint.mjs'], [], [], ['tools/lint.mjs'], ['tools/lint.mjs', 'tools/build.mjs'], ['tools/lint.mjs'], ['tools/lint.mjs']]);
    await commitFiles(cwd, { 'package.json': manifest({ ...scripts, lint: 'true', test: 'true' }) }, 'the work');
    expect(await owned()).toEqual([['package.json', 'scripts/tsc.sh', 'tools/lint.mjs', 'tools/pre.mjs'], ['package.json', 'tools/lint.mjs'], ['package.json'], [], ['package.json', 'tools/lint.mjs'], ['package.json', 'tools/lint.mjs', 'tools/build.mjs'], ['package.json', 'tools/lint.mjs'], ['package.json', 'tools/lint.mjs']]);
    // Git is asked what changed once a gate, and never for a check that has no own files.
    expect(asked).toBe(2);
  });

  it('are named five to a check, the rest counted', () => {
    const pinned = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    expect(pinnedNote([{ name: 'test', pinned }, { name: 'lint' }])).toBe('this task changed files its declared checks run, and they ran as it left them and as the base has them — test: a, b, c, d, e and 2 more');
  });

  it('run in a throwaway with them as the base has them, and never write the checkout the work is in', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'scripts/old.sh': 'old\n', 'scripts/tsc.sh': 'base\n' }, 'the project');
    const base = headSha(cwd);
    gitSync(cwd, ['rm', '-q', 'scripts/old.sh']);
    await commitFiles(cwd, { 'scripts/tsc.sh': 'work\n', 'scripts/new.sh': 'new\n' }, 'the work');
    const seen: string[] = [];
    const row = await pinnedCheck({ name: 'lint', cwd, ref: 'HEAD', from: base, paths: ['scripts/new.sh', 'scripts/old.sh', 'scripts/tsc.sh'], cut: cutBeside(cwd), asLeft: () => Promise.resolve({ name: 'lint', ok: true, evidence: 'clean as left' }) }, async (dir) => {
      seen.push(dir, String(existsSync(join(dir, 'scripts/new.sh'))), await readFile(join(dir, 'scripts/old.sh'), 'utf8'), await readFile(join(dir, 'scripts/tsc.sh'), 'utf8'), await readFile(join(cwd, 'scripts/tsc.sh'), 'utf8'));
      return { name: 'lint', ok: true, evidence: 'clean' };
    });
    expect([row.ok, 'warning' in row ? row.warning : undefined, seen.slice(1), existsSync(seen[0] ?? '')]).toEqual([true, true, ['false', 'old\n', 'base\n', 'work\n'], false]);
    expect([gitSync(cwd, ['status', '--porcelain']), gitSync(cwd, ['worktree', 'list']).split('\n').length]).toEqual(['', 1]);
  });

  it('run nothing where git cannot say what changed, and nothing pinned where the throwaway cannot be cut', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'scripts/tsc.sh': 'tsc\n' }, 'the project');
    let runs = 0;
    const run = (): Promise<{ readonly name: string; readonly ok: boolean; readonly evidence: string }> => { runs += 1; return Promise.resolve({ name: 'lint', ok: true, evidence: 'clean' }); };
    const unknown = await pinnedCheck({ name: 'lint', cwd, ref: 'HEAD', from: 'HEAD', paths: null, cut: cutBeside(cwd), asLeft: run }, run);
    expect(runs).toBe(0);
    const uncut = await pinnedCheck({ name: 'lint', cwd, ref: 'HEAD', from: 'HEAD', paths: ['scripts/tsc.sh'], cut: () => Promise.resolve(err('no room for a checkout')), asLeft: run }, () => Promise.reject(new Error('ran with no throwaway')));
    expect([unknown, uncut].map((r) => [r.ok, 'notChecked' in r, r.evidence])).toEqual([
      [false, true, 'not run: its own files, which this task changed, could not be laid as the base has them — git did not say what the task changed'],
      [false, true, 'not run: its own files, which this task changed, could not be laid as the base has them — no room for a checkout'],
    ]);
    // Where they could be named, the run as the task left them comes first; with no throwaway, no pinned run follows.
    expect(runs).toBe(1);
  });

  // Run only as the base had them, a program the task broke passed where the check's command runs it as its own file.
  it('run first as the task left them, and are red there without a pinned run', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'src/cli.ts': 'ok\n' }, 'the project');
    let pinned = 0;
    const left: Row = { name: 'boot', ok: false, evidence: 'exited 1' };
    const row = await pinnedCheck({ name: 'boot', cwd, ref: 'HEAD', from: 'HEAD', paths: ['src/cli.ts'], cut: cutBeside(cwd), asLeft: () => Promise.resolve(left) }, () => { pinned += 1; return Promise.resolve({ name: 'boot', ok: true, evidence: 'booted' }); });
    expect([row.ok, row.evidence, 'pinned' in row, pinned]).toEqual([false, "this task changed boot's own files (src/cli.ts), and as it left them the check failed\nexited 1", false, 0]);
  });
});
