import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { hashOf } from '../../core/prefix.js';
import { declarationOf } from '../../core/prefer.js';
import { commitAll, commitFiles, fixtureRepo, gitIn, tempRepo } from '../../workers/fixture.js';
import { benchDeclarationAt, writeBenchDeclaration } from './history.js';
import { carryHostMarks, hostOnlyTitles, loaderForNode, wallTestHome } from './jail-ready.js';
import { prepareSnapshot, repairTestRoot } from './preparation.js';

/** Today's file: what main marks host-only, each in one of the forms it uses (`workers/jail-fixture.ts`). */
const TODAY = [
  "onHost('reads the process table', async () => { expect(1).toBe(1); });",
  "it.runIf(darwin && !insideJail())('spells a case twin', () => { expect(1).toBe(1); });",
  "describe.skipIf(insideJail())('a hook of this repo', () => { it('runs it', () => { expect(1).toBe(1); }); });",
  "onSocket(`serves ${'a socket'}`, () => { expect(1).toBe(1); });",
  "it('runs anywhere', () => { expect(1).toBe(1); });",
].join('\n');
/** The same cases as a September snapshot wrote them: no jail helper yet, one case conditioned already. */
const OLD = [
  "it('reads the process table', async () => { expect(1).toBe(1); });",
  "it.runIf(darwin)('spells a case twin', () => { expect(1).toBe(1); });",
  "describe('a hook of this repo', () => { it('runs it', () => { expect(1).toBe(1); }); });",
  "test(`serves ${'a socket'}`, () => { expect(1).toBe(1); });",
  "it('runs anywhere', () => { expect(1).toBe(1); });",
  "it('is new since then', () => { expect(1).toBe(1); });",
].join('\n');

/** The titles a file's cases run under, inside a jail or not, as vitest's `skipIf`/`runIf` decide it. */
const ranIn = (text: string, env: Readonly<Record<string, string>>): readonly string[] => {
  const ran: string[] = [];
  const declare = (prefix: string) => (title: string, body: () => void): void => { ran.push(`${prefix}${title}`); body(); };
  const skipped = (): void => undefined;
  const runner = (prefix: string) => Object.assign(declare(prefix), { skipIf: (c: unknown) => (c === true ? skipped : declare(prefix)), runIf: (c: unknown) => (c === true ? declare(prefix) : skipped) });
  runInNewContext(text, { it: runner(''), test: runner(''), describe: runner('> '), expect: () => ({ toBe: () => undefined }), darwin: true, process: { env } });
  return ran;
};

describe("an old snapshot's tests made to run in the verifier's jail", () => {
  it('skips inside a jail the cases today’s tree runs only on the host, by title, and nothing else', () => {
    const ready = carryHostMarks(OLD, hostOnlyTitles(TODAY));
    expect(ready.split('\n').slice(0, 2)).toEqual([
      "it.skipIf((process.env['BRIEFY_JAILED'] ?? '') !== '')('reads the process table', async () => { expect(1).toBe(1); });",
      "it.runIf((darwin) && !((process.env['BRIEFY_JAILED'] ?? '') !== ''))('spells a case twin', () => { expect(1).toBe(1); });",
    ]);
    expect(ranIn(ready, {})).toEqual(ranIn(OLD, {}));
    expect(ranIn(ready, {})).toEqual(['reads the process table', 'spells a case twin', '> a hook of this repo', 'runs it', 'serves a socket', 'runs anywhere', 'is new since then']);
    expect(ranIn(ready, { BRIEFY_JAILED: 'seatbelt' })).toEqual(['runs anywhere', 'is new since then']);
    expect(ready.match(/expect\(/gu)).toHaveLength(OLD.match(/expect\(/gu)?.length ?? 0);
    expect(carryHostMarks(ready, hostOnlyTitles(TODAY))).toBe(ready);
    expect(hostOnlyTitles("it('reads the process table', () => {});").size).toBe(0);
  });

  it('passes a tsx loader by URL under node alone, as bun reads it as a preload it cannot find', () => {
    const old = "const loader = pathToFileURL(join(repo, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;\nconst args = ['--import', loader, cli, 'daemon'];\nconst other = ['--import', 'tsx', script];\n";
    const ready = loaderForNode(old);
    expect(ready).toContain("const args = [...(process.versions['bun'] === undefined ? ['--import', loader] : []), cli, 'daemon'];");
    expect(ready).toContain("const other = ['--import', 'tsx', script];");
    const argsUnder = (versions: Readonly<Record<string, string>>): unknown => runInNewContext(`${ready}\nargs`, { pathToFileURL: () => ({ href: 'file:///loader.mjs' }), join, repo: '/repo', cli: 'cli.ts', script: 's', process: { versions } });
    expect(argsUnder({ node: '24.0.0', bun: '1.3.0' })).toEqual(['cli.ts', 'daemon']);
    expect(argsUnder({ node: '24.0.0' })).toEqual(['--import', 'file:///loader.mjs', 'cli.ts', 'daemon']);
    expect(loaderForNode(ready)).toBe(ready);
  });

  it('gives a jailed run a home of its own, so an old product file finds no login of the developer’s, only a placeholder', () => {
    const config = repairTestRoot(readFileSync(new URL('./history-fixtures/h-7f106085-vitest.config.ts.txt', import.meta.url), 'utf8'));
    const walled = wallTestHome(config);
    const writes: string[] = [];
    const envOf = (env: Readonly<Record<string, string>>): unknown => runInNewContext(`${walled.replace(/^import .*;\n/gmu, '').replace('export default ', 'const config = ')}\nconfig.test.env`, {
      defineConfig: (c: unknown) => c, join, homedir: () => '/Users/someone', process: { env, pid: 42 },
      briefyMkdir: () => undefined, briefyWrite: (path: string, text: string) => { writes.push(`${path} ${text}`); },
    });
    expect(envOf({ BRIEFY_JAILED: 'seatbelt' })).toEqual({ BRIEFY_HOME: '/tmp/.briefy-test.42/home', TMPDIR: '/tmp/.briefy-test.42/tmp', HOME: '/tmp/.briefy-test.42/placeholder-login' });
    expect(writes).toEqual(['/tmp/.briefy-test.42/placeholder-login/.codex/auth.json {"tokens":{"access_token":""}}\n']);
    expect(envOf({})).toEqual({ BRIEFY_HOME: '/Users/someone/.briefy-test.42/home', TMPDIR: '/Users/someone/.briefy-test.42/tmp' });
    expect(writes).toHaveLength(1);
    expect(wallTestHome(walled)).toBe(walled);
    const newer = "const NO_LOGIN = walledHomes(join(root, 'no-login'));\nconst env = { BRIEFY_HOME: join(root, 'home'), ...NO_LOGIN };\n";
    expect(wallTestHome(newer)).toBe(newer);
  });
});

describe('a tiny old-style tree, prepared', () => {
  it('changes only the config and the test files today’s tree marks, and its declaration says it was prepared', async () => {
    const config = readFileSync(new URL('./history-fixtures/h-7f106085-vitest.config.ts.txt', import.meta.url), 'utf8');
    const cli = "const loader = pathToFileURL(join(repo, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;\nit('prints the help', () => { spawn(process.execPath, ['--import', loader, cli]); });\n";
    const dir = await tempRepo();
    writeBenchDeclaration(dir, {});
    await commitFiles(dir, { 'vitest.config.ts': config, 'src/workers/pool.test.ts': OLD, 'src/cli.test.ts': cli, 'src/plain.test.ts': OLD }, 'snapshot');
    const checks = declarationOf(await readFile(join(dir, '.briefy.json'), 'utf8'))?.checks;
    expect(benchDeclarationAt(dir)).toBe(hashOf(JSON.stringify({ checks })).slice(0, 12));
    const today = await fixtureRepo({ 'src/workers/pool.test.ts': TODAY, 'src/cli.test.ts': "onHost('prints the help', () => {});\n" }, 'today');
    expect(prepareSnapshot(dir, { today, hidden: [] })).toEqual(['src/cli.test.ts', 'src/workers/pool.test.ts', 'vitest.config.ts']);
    expect(await readFile(join(dir, 'src/plain.test.ts'), 'utf8')).toBe(OLD);
    expect(await readFile(join(dir, 'src/cli.test.ts'), 'utf8')).toBe("const loader = pathToFileURL(join(repo, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;\nit.skipIf((process.env['BRIEFY_JAILED'] ?? '') !== '')('prints the help', () => { spawn(process.execPath, [...(process.versions['bun'] === undefined ? ['--import', loader] : []), cli]); });\n");
    commitAll(dir, 'Prepare historical tests for the current runner\n\nwhy');
    // The config's root line and env line, and the import that writes the walled HOME's placeholder sign-in.
    expect(gitIn(dir, ['diff', '--numstat', 'HEAD^', 'HEAD']).split('\n')).toEqual(['1\t1\tsrc/cli.test.ts', '4\t4\tsrc/workers/pool.test.ts', '3\t2\tvitest.config.ts']);
    const prepared = benchDeclarationAt(dir);
    expect(prepared).not.toBe(hashOf(JSON.stringify({ checks })).slice(0, 12));
    expect(benchDeclarationAt(dir)).toBe(prepared);
    expect(prepareSnapshot(dir, { today, hidden: [] })).toEqual([]);
  });
});

describe('a test main fixed for the jail after it had marked it host-only (repo-reconcile.test.ts, #217)', () => {
  it('still skips the old case in a jail, and leaves the task’s hidden test files as the snapshot has them', async () => {
    const marked = "describe('reconciling repo spellings at boot', () => {\n  onHost('follows a symlink onto the folder it points at', () => { expect(1).toBe(1); });\n});\n";
    const today = await fixtureRepo({ 'src/harness/repo-reconcile.test.ts': marked }, 'mark the case the jail cannot run');
    // Main's later fix: the folder spelled as the store spells it, so the case holds in the jail and is marked no more.
    await commitFiles(today, { 'src/harness/repo-reconcile.test.ts': marked.replace('onHost(', 'it(') }, 'run the case inside the jail too');
    expect(hostOnlyTitles(await readFile(join(today, 'src/harness/repo-reconcile.test.ts'), 'utf8')).size).toBe(0);
    const old = "describe('reconciling repo spellings at boot', () => {\n  it('follows a symlink onto the folder it points at', () => { expect(1).toBe(1); });\n});\n";
    const dir = await fixtureRepo({ 'src/harness/repo-reconcile.test.ts': old, 'src/workers/pool.test.ts': OLD, 'src/core/same-path.test.ts': OLD }, 'snapshot');
    await commitFiles(today, { 'src/core/same-path.test.ts': TODAY, 'src/workers/pool.test.ts': TODAY }, 'marks in two more files');
    expect(prepareSnapshot(dir, { today, hidden: ['src/core/same-path.test.ts'] })).toEqual(['src/harness/repo-reconcile.test.ts', 'src/workers/pool.test.ts']);
    const ready = await readFile(join(dir, 'src/harness/repo-reconcile.test.ts'), 'utf8');
    expect(ranIn(ready, {})).toEqual(['> reconciling repo spellings at boot', 'follows a symlink onto the folder it points at']);
    expect(ranIn(ready, { BRIEFY_JAILED: 'seatbelt' })).toEqual(['> reconciling repo spellings at boot']);
    expect(await readFile(join(dir, 'src/core/same-path.test.ts'), 'utf8')).toBe(OLD);
  });
});
