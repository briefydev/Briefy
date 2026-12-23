import { readFileSync } from 'node:fs';
import { mkdir, symlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it, onTestFinished, vi } from 'vitest';
import { runDirs, testRoot } from '../../vitest.config.js';
import { JAILED, SOCKET_SCRATCH } from './jail-backend.js';
import { homeSocketTooLong, inScratch, npmHomeMade, scratchOf } from './scratch.js';
import { HOST } from '../core/budgets.js';
import { paths, socketTooLong, toolHome } from '../core/paths.js';
import { tempDir } from './fixture.js';
import { real } from './jail-paths.js';

const CHECKOUT = '/Users/owner/work/repo';

/** The worker scratch a test run's pool takes inside the lease a host whose home is `home` hands its worker: from
 *  '/Users/owner', as long as the owner's own, the lease is 41 bytes. The run's pid is the longest macOS gives. */
const inLease = (home: string): { readonly lease: string; readonly dir: string } => {
  const lease = join(home, '.briefy', 'tmp', '0'.repeat(16));
  const jailed = { [JAILED]: 'seatbelt', [SOCKET_SCRATCH]: lease, TMPDIR: lease };
  const run = runDirs(testRoot(jailed, 99_999));
  return { lease, dir: scratchOf(CHECKOUT, { env: { ...jailed, TMPDIR: run.TMPDIR }, home: run.BRIEFY_HOME }).dir };
};

// The owner, 2026-10-21: every real pool a test run booted inside a worker's lease was refused before a worker started,
// its scratch under the run's home under the lease — '/t.<pid>/home/tmp/<key>' and a socket's room, 116 bytes.
it('fits a test run’s worker scratch and its socket beneath the lease’s own scratch, with room for a longer home', () => {
  const owners = inLease('/Users/owner');
  expect(owners.dir.startsWith(`${owners.lease}/`)).toBe(true);
  const longer = inLease(`/Users/${'v'.repeat(13)}`);
  expect(longer.dir.startsWith(`${longer.lease}/`)).toBe(true);
  expect(() => inLease(`/Users/${'v'.repeat(40)}`)).toThrow('a unix socket path must stay under 100');
});

it('keeps an unjailed home’s scratch where it was', () => {
  expect(scratchOf(CHECKOUT, { env: {}, home: '/Users/owner/.briefy' }).dir).toMatch(/^\/Users\/owner\/\.briefy\/tmp\/[0-9a-f]{16}$/u);
});

it('checks the full home socket reservation in bytes, accepting the existing inclusive limit', () => {
  // /tmp/<16 hex>/<40 reserved> needs 62 bytes beyond the home.
  const home = `/${'h'.repeat(HOST.socketPathBytes - 63)}`;
  expect(homeSocketTooLong(home)).toBe('');
  expect(() => scratchOf(CHECKOUT, { env: {}, home })).not.toThrow();
  const longer = `${home}h`;
  expect(socketTooLong(join(longer, 'briefy.sock'))).toBe('');
  expect(homeSocketTooLong(longer)).toContain(`a unix socket path must stay under ${String(HOST.socketPathBytes)}`);
  // One sentence for a home too long, whichever socket finds it: the fix is said once, as `socketTooLong` says it.
  expect(homeSocketTooLong(longer)).toMatch(/ — set BRIEFY_HOME to a shorter directory, such as BRIEFY_HOME=\/tmp\/briefy$/u);
  expect(homeSocketTooLong(longer).split('BRIEFY_HOME=')).toHaveLength(2);
  expect(homeSocketTooLong(`${home.slice(0, -1)}é`)).toContain('worker scratch:');
});

it('checks a new home under a symlink using the longer path its workers will inherit', async () => {
  const root = await tempDir();
  const target = join(root, 'h'.repeat(HOST.socketPathBytes));
  await mkdir(target);
  const link = join(root, 'short');
  await symlink(target, link);
  const refusal = homeSocketTooLong(join(link, 'new', 'home'));
  expect(refusal).toContain(join(real(target), 'new', 'home', 'tmp'));
  expect(refusal).toContain('BRIEFY_HOME=/tmp/briefy');
});

/** Follow emitted imports, including re-exports and dynamic imports, while erasing type-only dependencies. */
const runtimeImports = (file: string): readonly string[] => {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
  });
  return ts.preProcessFile(outputText).importedFiles
    .map(({ fileName }) => fileName)
    .filter((name) => name.startsWith('.'))
    .map((name) => resolve(dirname(file), name.replace(/\.js$/u, '.ts')));
};

it('keeps scratch’s runtime import graph clear of room-home and jail', () => {
  const pending = [join(import.meta.dirname, 'scratch.ts')];
  const visited = new Set<string>();
  const forbidden: string[] = [];
  for (const file of pending) {
    if (visited.has(file)) continue;
    visited.add(file);
    if (file === join(import.meta.dirname, 'room-home.ts') || file === join(import.meta.dirname, 'jail.ts')) {
      forbidden.push(basename(file));
      continue;
    }
    pending.push(...runtimeImports(file));
  }
  expect(forbidden).toEqual([]);
});

it('gives npm in a jail a cache folder in the tool home whose packages are yours, and leaves one you name alone', async () => {
  const home = real(await tempDir()), original = paths.home;
  Object.defineProperty(paths, 'home', { value: real(await tempDir()) });
  vi.stubEnv('npm_config_cache', '');
  onTestFinished(() => { vi.unstubAllEnvs(); Object.defineProperty(paths, 'home', { value: original }); });
  const named = (over: { readonly temps?: readonly string[]; readonly home?: string } = {}): boolean =>
    inScratch((file, args) => ({ file, args }), { home, ...over }, { kept: false })('true', []).args.includes(`npm_config_cache=${join(toolHome(), 'npm')}`);
  await npmHomeMade(home);
  expect(named()).toBe(false);
  await mkdir(join(home, '.npm', '_cacache'), { recursive: true });
  await npmHomeMade(home);
  expect(real(join(toolHome(), 'npm', '_cacache'))).toBe(join(home, '.npm', '_cacache'));
  // Not by a jail that does not write the tool home, nor for another home.
  expect([named(), named({ temps: [] }), named({ home: real(await tempDir()) })]).toEqual([true, false, false]);
  vi.stubEnv('npm_config_cache', '/elsewhere');
  expect(named()).toBe(false);
});
