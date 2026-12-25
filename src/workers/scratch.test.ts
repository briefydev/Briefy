import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { mkdir, rm, symlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it, onTestFinished, vi } from 'vitest';
import { runDirs, testRoot } from '../../vitest.config.js';
import { JAILED, SOCKET_SCRATCH } from './jail-backend.js';
import { createScratches, dropGoalFiles, dropInstallsOf, dropScratch, goalFilesOf, homeSocketTooLong, inScratch, installsOf, keepInstalls, readyCaches, scratchOf, takeInstalls } from './scratch.js';
import { HOST } from '../core/budgets.js';
import { paths, socketTooLong, toolHome } from '../core/paths.js';
import { tempDir } from './fixture.js';
import { real } from './jail-paths.js';
import { readOnlyInside } from './unremovable-fixture.js';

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

/** A person's home, and Briefy's own moved to a new folder for the test. */
const homes = async (): Promise<string> => {
  const original = paths.home;
  Object.defineProperty(paths, 'home', { value: real(await tempDir()) });
  onTestFinished(() => { Object.defineProperty(paths, 'home', { value: original }); });
  return real(await tempDir());
};

it('makes npm’s cache folder ready for each jail: your packages by a link, a folder of its own where you have none', async () => {
  const home = await homes(), yours = join(home, '.npm', '_cacache'), ours = join(toolHome(), 'npm', '_cacache');
  // None yet: the folder is there for npm to make its own in.
  readyCaches({ home });
  expect([existsSync(join(toolHome(), 'npm')), existsSync(ours)]).toEqual([true, false]);
  await mkdir(yours, { recursive: true });
  readyCaches({ home });
  readyCaches({ home });
  expect(readlinkSync(ours)).toBe(yours);
  // Your packages cleaned away: a link to nothing would stop npm.
  await rm(join(home, '.npm'), { recursive: true });
  readyCaches({ home });
  expect(lstatSync(ours, { throwIfNoEntry: false })).toBeUndefined();
  // What npm made there meanwhile is kept, though yours are back.
  await mkdir(join(ours, 'index-v5'), { recursive: true });
  await mkdir(yours, { recursive: true });
  readyCaches({ home });
  expect([lstatSync(ours).isDirectory(), existsSync(join(ours, 'index-v5'))]).toEqual([true, true]);
});

it('makes pnpm’s store where pnpm’s folder is, and nothing where it is not', async () => {
  const home = await homes(), pnpm = join(home, '.local', 'share', 'pnpm');
  readyCaches({ home });
  expect(existsSync(join(home, '.local'))).toBe(false);
  await mkdir(pnpm, { recursive: true });
  for (const none of [{ home, temps: [] }, { home, backend: 'off' }]) readyCaches(none);
  expect(existsSync(join(pnpm, 'store'))).toBe(false);
  readyCaches({ home });
  expect(existsSync(join(pnpm, 'store'))).toBe(true);
});

it('names npm’s cache folder in every jail that writes the tool home, and has it ask no registry where none can be reached', () => {
  const named = (s: Omit<Parameters<typeof inScratch>[1], 'home'>): readonly string[] =>
    inScratch((file, args) => ({ file, args }), { home: '/Users/dev', ...s }, { kept: false })('true', []).args.filter((a) => a.startsWith('npm_config_'));
  const cache = `npm_config_cache=${join(toolHome(), 'npm')}`;
  const reaching = [{ net: 'https' }, { net: 'proxied', proxy: 47124, scratch: '/s' }].map(named), shut = [{ net: 'none' }, { net: 'local' }, { net: 'loopback' }, { net: 'proxied', proxy: 0 }].map(named);
  expect(reaching).toEqual(reaching.map(() => [cache]));
  expect(shut).toEqual(shut.map(() => [cache, 'npm_config_prefer_offline=true']));
  expect([named({ temps: [] }), named({ backend: 'off' })]).toEqual([[], []]);
});

/** `drop` takes `dir` away though a folder in it cannot be removed, and says once what is left. */
const takesAway = async (dir: string, drop: Parameters<typeof readOnlyInside>[1]): Promise<void> => {
  expect(await readOnlyInside(dir, drop)).toEqual({ said: 1, unhandled: 0 });
  expect(existsSync(dir)).toBe(false);
};

it('is dropped though a folder in it cannot be removed: the daemon stays up, and its log names what is left', async () => {
  const scratches = createScratches(), dir = scratches.for('/a/checkout');
  await takesAway(dir, () => { scratches.drop('/a/checkout'); });
});

it('takes what a work’s Maven builds installed with it, no other work’s, and nothing through a link', async () => {
  const scratches = createScratches(), scratch = basename(scratches.for('/a/builds')), maven = join(toolHome(), 'maven'), installed = join(maven, 'installed'), elsewhere = join(await tempDir(), 'elsewhere');
  const works = [scratch, 'g-ends', 'g-stays'].sort(), make = (at: string): void => { for (const work of works) mkdirSync(join(at, work), { recursive: true }); };
  const dropped = async (): Promise<void> => { scratches.for('/a/builds'); scratches.drop('/a/builds'); await dropGoalFiles('g-ends'); };
  rmSync(maven, { recursive: true, force: true });
  make(installed);
  await dropped();
  await vi.waitFor(() => { expect(readdirSync(installed)).toEqual(['g-stays']); });
  rmSync(installed, { recursive: true });
  make(elsewhere);
  symlinkSync(elsewhere, installed);
  await dropped();
  expect(readdirSync(elsewhere).sort()).toEqual(works);
  rmSync(maven, { recursive: true, force: true });
});

it('keeps what a task’s Maven builds installed when its checkout is given back, for its merge and its next checkout, until it is over', async () => {
  const scratches = createScratches(), installed = join(toolHome(), 'maven', 'installed'), first = '/a/given-back', next = '/a/resumed', other = '/a/other';
  const task = (id: string, worktree: string | null): string => join(installed, installsOf({ id, goalId: null, worktree })), holds = (at: string): boolean => existsSync(join(at, 'module'));
  rmSync(installed, { recursive: true, force: true });
  for (const at of [task('t1', first), task('t2', other)]) mkdirSync(join(at, 'module'), { recursive: true });
  scratches.for(first);
  scratches.drop(first, { installs: 'kept' });
  keepInstalls({ id: 't1', worktree: first });
  expect([holds(task('t1', '')), holds(task('t1', first))]).toEqual([true, false]);
  takeInstalls('t1', next);
  expect([holds(task('t1', next)), holds(task('t1', ''))]).toEqual([true, false]);
  keepInstalls({ id: 't1', worktree: next });
  await dropInstallsOf((work) => work === 't1');
  expect([holds(task('t1', '')), holds(task('t2', other))]).toEqual([false, true]);
  rmSync(installed, { recursive: true });
});

// A task dropped by hand and a goal that ends wait for these: one that failed there left the rest of the work undone.
it.each([
  ['a checkout’s scratch', () => scratchOf('/a/dropped').dir, () => dropScratch('/a/dropped')],
  ['a goal’s files', () => goalFilesOf('g-dropped'), () => dropGoalFiles('g-dropped')],
])('takes away %s though a folder in it cannot be removed, and whoever waits for it goes on', (_, at, drop) => takesAway(at(), drop));
