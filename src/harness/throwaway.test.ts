// A throwaway checkout: what a film's side is served from and what the re-gate runs a merge's checks in — code
// nobody has read, so nothing of it runs while the checkout is cut, and nothing it writes reaches the user's own.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { paths, toolHome } from '../core/paths.js';
import { ok } from '../core/result.js';
import { daemonGit, SIGNPOST_MOVED, workerTree } from '../workers/daemon-git.js';
import { commitAll, gitIn, tempRepo } from '../workers/fixture.js';
import { git } from './results.js';
import { checkoutAt, freshIn, reinstallIn } from './throwaway.js';
import { onHost } from '../workers/jail-fixture.js';
import * as verifier from './verify.js';
import * as jail from '../workers/jail.js';
import * as spawnOff from '../workers/spawn-off.js';
import { dropEndedCopies } from '../workers/left-copies.js';
import { keptInstalls } from '../workers/worktree.js';
import { mainCheckoutOf } from '../core/repo.js';
import { installsFor, keyOf, MADE_FROM } from '../workers/deps.js';
import { gitWritableOf } from '../workers/checkout-common.js';

/** A throwaway checkout of the repo's HEAD, or the test stops. */
const cutAt = async (repo: string): Promise<{ readonly value: { readonly dir: string; readonly drop: () => Promise<void> } }> => {
  const out = await checkoutAt(git, repo, 'HEAD');
  if (!out.ok) throw new Error(out.error);
  return out;
};

/** A checkout of the repo whose install finished — `vite` in it, and the mark npm writes last. */
const installedCheckout = async (repo: string): Promise<string> => {
  const task = join(await mkdtemp(join(tmpdir(), 'briefy-task-')), 'wt');
  gitIn(repo, ['worktree', 'add', '-q', '--detach', task, 'HEAD']);
  mkdirSync(join(task, 'node_modules', 'vite', 'bin'), { recursive: true });
  writeFileSync(join(task, 'node_modules', 'vite', 'bin', 'vite.js'), 'x\n');
  writeFileSync(join(task, 'node_modules', '.package-lock.json'), '{}');
  return task;
};

const OWN_SAID = 'checked with the packages this task installed; Briefy could not install them itself';

/** The main checkout's own packages, installed there now. */
const installedInMain = (repo: string): void => {
  mkdirSync(join(repo, 'node_modules', 'clean'), { recursive: true });
  writeFileSync(join(repo, 'node_modules', 'clean', 'from'), 'the main checkout');
  writeFileSync(join(repo, 'node_modules', '.package-lock.json'), '{}');
};
/** …and its virtualenv. */
const venvInMain = (repo: string): void => {
  mkdirSync(join(repo, '.venv'));
  writeFileSync(join(repo, '.venv', 'pyvenv.cfg'), 'home = /usr\n');
};

/** A goal beside a finished install, optionally moved elsewhere with a link left in its place. */
const goalBeside = async (repo: string, elsewhere?: string): Promise<string> => {
  const sibling = await installedCheckout(repo);
  if (elsewhere !== undefined) {
    renameSync(join(sibling, 'node_modules'), elsewhere);
    symlinkSync(elsewhere, join(sibling, 'node_modules'));
  }
  const goal = join(await mkdtemp(join(tmpdir(), 'briefy-goal-')), 'wt');
  gitIn(repo, ['worktree', 'add', '-q', '--detach', goal, 'HEAD']);
  return goal;
};

describe('a throwaway checkout', () => {
  // In the jail a write through one link into the user's `node_modules` is refused, and Vite writes its `.vite` there.
  it('links the repo’s packages one by one: what runs there writes into its own node_modules, never the owner’s', async () => {
    const repo = await tempRepo();
    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(join(repo, 'node_modules', '.vite'));
    writeFileSync(join(repo, 'node_modules', '.package-lock.json'), '{}');
    const out = await cutAt(repo);
    const installed = join(out.value.dir, 'node_modules');
    expect([lstatSync(installed).isSymbolicLink(), lstatSync(join(installed, 'pkg')).isSymbolicLink(), existsSync(join(installed, '.vite'))]).toEqual([false, true, false]);
    mkdirSync(join(installed, '.vite', 'deps'), { recursive: true });
    await out.value.drop();
    expect([existsSync(join(repo, 'node_modules', '.vite', 'deps')), existsSync(join(repo, 'node_modules', 'pkg'))]).toEqual([false, true]);
  });

  // With no lockfile there is no clean install to make: the main checkout's packages, the work's own, or none.
  it('takes the packages of the work’s own checkout where the main one has none, and never another task’s', async () => {
    const repo = await tempRepo(), task = await installedCheckout(repo);
    const cut = async (of: string, own?: string): Promise<readonly unknown[]> => {
      const out = await checkoutAt(git, of, gitIn(repo, ['rev-parse', 'HEAD']).trim(), { own });
      if (!out.ok) throw new Error(out.error);
      const vite = join(out.value.dir, 'node_modules', 'vite');
      const found = [out.value.has, existsSync(vite) && !lstatSync(vite).isSymbolicLink()];
      await out.value.drop();
      return found;
    };
    const none = { said: 'the checks ran without node_modules: the main checkout has none finished, and nor does this work', without: true };
    expect(await cut(repo)).toEqual([none, false]);
    const own = [{ said: OWN_SAID, without: false }, true];
    expect([await cut(repo, task), await cut(task)]).toEqual([own, own]);
    expect(existsSync(join(task, 'node_modules', 'vite', 'bin', 'vite.js'))).toBe(true);
    // Work whose checkout is gone names an empty path, which would resolve to the folder this process stands in.
    const was = process.cwd();
    process.chdir(task);
    try {
      expect(await cut(repo, '')).toEqual([none, false]);
    } finally {
      process.chdir(was);
    }
  });

  it('says a virtualenv is the main checkout’s, but where it was made for the same lockfile', async () => {
    const repo = await tempRepo(), said: string[] = [];
    const commit = (text: string): void => { writeFileSync(join(repo, 'uv.lock'), text); commitAll(repo, text); utimesSync(join(repo, 'uv.lock'), 1, 1); };
    writeFileSync(join(repo, '.gitignore'), '.venv\n');
    commit('lock 1');
    venvInMain(repo);
    const first = gitIn(repo, ['rev-parse', 'HEAD']).trim();
    commit('lock 2');
    for (const ref of ['HEAD', first]) {
      const out = await checkoutAt(git, repo, ref);
      if (!out.ok) throw new Error(out.error);
      said.push(out.value.has.said);
      expect(existsSync(join(out.value.dir, '.venv', 'pyvenv.cfg'))).toBe(true);
      await out.value.drop();
    }
    expect(said).toEqual(['', 'the checks ran on the main checkout\'s .venv, which may not be the one this work names']);
  });

  /** A repo with a lockfile committed and nothing installed; `commit` lands files on it and answers the commit's sha. */
  const locked = async () => {
    const repo = await tempRepo();
    const commit = (files: Readonly<Record<string, string>>): string => {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
      commitAll(repo, Object.keys(files).join(' '));
      return gitIn(repo, ['rev-parse', 'HEAD']);
    };
    return { repo, commit, first: commit({ 'package-lock.json': 'lock 1' }) };
  };
  /** Stands in for npm: the packages written with the lockfile they came from, and what else an install writes. */
  const installing = (o: { readonly ok?: boolean; readonly also?: string } = {}) => {
    const npm = vi.spyOn(verifier, 'command').mockImplementation(async (dir, name) => {
      await mkdir(join(dir, 'node_modules', 'clean'), { recursive: true });
      writeFileSync(join(dir, 'node_modules', 'clean', 'from'), readFileSync(join(dir, 'package-lock.json')));
      writeFileSync(join(dir, 'node_modules', '.package-lock.json'), '{}');
      if (o.also !== undefined) writeFileSync(join(dir, o.also), 'made by the install');
      return { name, ok: o.ok ?? true, evidence: 'a stand-in' };
    });
    onTestFinished(() => { npm.mockRestore(); });
    return npm.mock.calls;
  };
  /** What a check at `ref` finds: the lockfile its packages came from, and what is said of them. */
  const packagesAt = async (repo: string, ref: string, base?: string, own?: string): Promise<readonly [string | null, string]> => {
    const out = await checkoutAt(git, repo, ref, { own, ...(base === undefined ? {} : { base }) });
    if (!out.ok) throw new Error(out.error);
    const from = join(out.value.dir, 'node_modules', 'clean', 'from'), found = existsSync(from) ? readFileSync(from, 'utf8') : null;
    await out.value.drop();
    return [found, out.value.has.said];
  };

  // Main fast-forwarded to a lockfile nobody installed: the same lockfile text is not the same install.
  it.each(['marked', 'unmarked'])('installs from its own lockfile, whatever the other checkouts of the repo hold (%s)', async (how) => {
    const { repo, first } = await locked(), before = Date.now() / 1000 - 60;
    mkdirSync(join(repo, 'node_modules', 'old-only'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', '.package-lock.json'), '{}');
    utimesSync(join(repo, 'node_modules', '.package-lock.json'), before, before);
    const task = await installedCheckout(repo);
    if (how === 'marked') writeFileSync(join(task, 'node_modules', MADE_FROM), keyOf({ file: join(task, 'package-lock.json'), text: 'lock 1' }));
    const installs = installing(), out = await checkoutAt(git, repo, first, { base: first });
    if (!out.ok) throw new Error(out.error);
    const at = join(out.value.dir, 'node_modules');
    expect([existsSync(join(at, 'old-only')), existsSync(join(at, 'vite')), existsSync(join(at, 'clean')), out.value.has.said, installs.length]).toEqual([false, false, true, '', 1]);
    await out.value.drop();
  });

  it('links the main checkout’s packages where they are the ones its lockfile names, and installs nothing', async () => {
    const { repo, first } = await locked(), installs = installing();
    installedInMain(repo);
    expect([await packagesAt(repo, first, first), installs.length]).toEqual([['the main checkout', ''], 0]);
  });

  it('installs once for a lockfile that landed, and once for a tree that changes it until that tree lands', async () => {
    const { repo, commit, first } = await locked(), installs = installing();
    const work = commit({ 'a.txt': 'work' }), added = commit({ 'package-lock.json': 'lock 2' }), after = commit({ 'a.txt': 'more' });
    const counted = async (ref: string, base: string): Promise<readonly [string | null, number]> => [(await packagesAt(repo, ref, base))[0], installs.length];
    expect([await counted(first, first), await counted(work, first)]).toEqual([['lock 1', 1], ['lock 1', 1]]);
    // Not landed: kept for its own tree alone.
    expect([await counted(added, work), await counted(added, work), await counted(after, work)]).toEqual([['lock 2', 2], ['lock 2', 2], ['lock 2', 3]]);
    // Landed: every checkout on that lockfile has it.
    expect([await counted(commit({ 'a.txt': 'yet more' }), added), await counted(commit({ 'a.txt': 'the last' }), added)]).toEqual([['lock 2', 3], ['lock 2', 3]]);
  });

  it.each(['.npmrc', 'package.json', 'patches/clean.patch'])('installs again for a tree that changes %s beside the same lockfile, and not once it landed', async (file) => {
    const { repo, commit, first } = await locked(), installs = installing();
    mkdirSync(join(repo, 'patches'));
    const changed = commit({ [file]: '{}' });
    await packagesAt(repo, first, first);
    expect(installs.length).toBe(1);
    await packagesAt(repo, changed, first);
    expect(installs.length).toBe(2);
    await packagesAt(repo, commit({ 'a.txt': 'after it' }), changed);
    expect(installs.length).toBe(2);
  });

  it('never takes the main checkout’s packages as the ones of a tree whose settings differ', async () => {
    const { repo, commit, first } = await locked();
    commit({ '.npmrc': 'legacy-peer-deps=true' });
    installing();
    installedInMain(repo);
    expect(await packagesAt(repo, first, first)).toEqual(['lock 1', '']);
  });

  it('tries a failing install once for the commit work lands on and once for its own tree', async () => {
    const { repo, commit, first } = await locked(), work = commit({ 'a.txt': 'work' }), installs = installing({ ok: false });
    await packagesAt(repo, first, first);
    expect(installs.length).toBe(1);
    const each = [await packagesAt(repo, work, first), await packagesAt(repo, work, first)];
    expect([each[0]?.[1], each[1], installs.length]).toEqual(['a clean install from package-lock.json failed: the checks ran without the packages it names', each[0], 2]);
  });

  it('tries a failed install again after ten minutes', async () => {
    const { repo, first } = await locked(), how = { ok: false }, installs = installing(how), start = Date.now();
    await packagesAt(repo, first, first);
    how.ok = true;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start + 60_000);
    onTestFinished(() => { clock.mockRestore(); });
    expect([(await packagesAt(repo, first, first))[0], installs.length]).toEqual([null, 1]);
    clock.mockReturnValue(Date.parse(new Date().toISOString()) + 11 * 60_000);
    expect([await packagesAt(repo, first, first), installs.length]).toEqual([['lock 1', ''], 2]);
  });

  it('says it ran without packages where the work took away the lockfile and no checkout of its own has any', async () => {
    const { repo, first } = await locked();
    gitIn(repo, ['rm', '-q', 'package-lock.json']);
    commitAll(repo, 'no lockfile');
    const out = await checkoutAt(git, repo, 'HEAD', { base: first });
    if (!out.ok) throw new Error(out.error);
    await out.value.drop();
    expect(out.value.has.without).toBe(true);
  });

  it.each([
    ['package-lock.json', ['npm_config_cache="$0/npm"', 'XDG_CACHE_HOME="$0/cache"', 'TMPDIR="$0/tmp"']],
    ['pnpm-lock.yaml', ['npm_config_cache="$0/npm"', 'XDG_CACHE_HOME="$0/cache"', '--store-dir "$0/pnpm"']],
    ['yarn.lock', ['npm_config_cache="$0/npm"', 'XDG_CACHE_HOME="$0/cache"', 'YARN_CACHE_FOLDER="$0/yarn"', '--cache-folder "$0/yarn"']],
    ['bun.lock', ['npm_config_cache="$0/npm"', 'XDG_CACHE_HOME="$0/cache"', 'BUN_INSTALL_CACHE_DIR="$0/bun"']],
  ] as const)('installs for a check from %s with caches of its own alone, and a work folder’s as before', async (lock, named) => {
    const repo = await tempRepo();
    const commit = (text: string): string => { writeFileSync(join(repo, lock), text); commitAll(repo, text); return gitIn(repo, ['rev-parse', 'HEAD']).trim(); };
    const landed = commit('lock 1'), work = commit('a longer lock 2'), asked: { readonly caches: string; readonly there: boolean; readonly line: string }[] = [];
    const jails = vi.spyOn(jail, 'jailFor');
    const manager = vi.spyOn(verifier, 'command').mockImplementation(async (dir, name, jailed) => {
      await mkdir(join(dir, 'node_modules'), { recursive: true });
      writeFileSync(join(dir, 'node_modules', '.package-lock.json'), '{}');
      const caches = jailed.args.at(-1) ?? '';
      asked.push({ caches, there: existsSync(caches), line: jailed.args.at(-2) ?? '' });
      return { name, ok: true, evidence: 'a stand-in' };
    });
    onTestFinished(() => { manager.mockRestore(); jails.mockRestore(); });
    await packagesAt(repo, landed, landed);
    await packagesAt(repo, work, landed);
    const specs = jails.mock.calls.map(([spec]) => spec);
    await freshIn(repo);
    const checks = asked.slice(0, 2), shut = [join(toolHome(), 'npm'), join(toolHome(), 'bun'), '/tmp/briefy-cache.a1/cache'];
    expect(checks.map((one) => [one.there, existsSync(one.caches)])).toEqual([[true, true], [true, false]]);
    expect([checks[0]?.caches, checks.slice(1).map((one) => dirname(one.caches))]).toEqual([`${keptInstalls(mainCheckoutOf(repo))}.caches`, [paths.checks]]);
    expect(checks.map((one) => named.filter((part) => !one.line.includes(part)))).toEqual([[], []]);
    expect(specs.map((spec, i) => [join(checks[i]?.caches ?? '', 'npm'), ...shut].map(jail.jailRules(spec).writes))).toEqual([[true, false, false, false], [true, false, false, false]]);
    expect([asked.at(-1)?.line, jails.mock.lastCall?.[0].temps]).toEqual(['-c', undefined]);
  });

  it('installs again for another version of what runs the install', async () => {
    const { repo, first } = await locked(), installs = installing(), run = spawnOff.execOff;
    let version = 'v24.0.0';
    const asked = vi.spyOn(spawnOff, 'execOff').mockImplementation((file, args, o) => (file === 'node' ? Promise.resolve({ stdout: `${version}\n`, stderr: '' }) : run(file, args, o)));
    onTestFinished(() => { asked.mockRestore(); });
    await packagesAt(repo, first, first);
    await packagesAt(repo, first, first);
    expect(installs.length).toBe(1);
    version = 'v26.0.0';
    await packagesAt(repo, first, first);
    expect(installs.length).toBe(2);
  });

  it('installs itself where a file the main checkout’s install read was written after it', async () => {
    const { repo, commit } = await locked(), head = commit({ 'package.json': '{}' }), later = Date.now() / 1000 + 60;
    installing();
    installedInMain(repo);
    expect(await packagesAt(repo, head, head)).toEqual(['the main checkout', '']);
    utimesSync(join(repo, 'package.json'), later, later);
    expect(await packagesAt(repo, head, head)).toEqual(['lock 1', '']);
  });

  it('installs again where an install wrote past its packages’ folder, which a copy of that folder would lack', async () => {
    const { repo, first } = await locked(), installs = installing({ also: 'built.txt' });
    await packagesAt(repo, first);
    expect([await packagesAt(repo, first), installs.length]).toEqual([['lock 1', ''], 2]);
  });

  it('says so where a clean install fails: the main checkout’s packages, else the work’s own, or none, and never another task’s', async () => {
    const { repo, first } = await locked();
    const task = await installedCheckout(repo);
    installing({ ok: false });
    const none = 'a clean install from package-lock.json failed: the checks ran without the packages it names';
    const goal = await goalBeside(repo);
    expect([await packagesAt(repo, first, first), await reinstallIn(git, repo, goal), existsSync(join(goal, 'node_modules'))]).toEqual([[null, none], { said: none, without: true }, false]);
    expect(await packagesAt(repo, first, first, task)).toEqual([null, OWN_SAID]);
    installedInMain(repo);
    utimesSync(join(repo, 'node_modules', '.package-lock.json'), 1, 1);
    const old = 'a clean install from package-lock.json failed: the checks ran on the main checkout\'s packages, which may not be the ones it names';
    expect([await packagesAt(repo, first, first), await reinstallIn(git, repo, goal), existsSync(join(goal, 'node_modules', 'clean'))]).toEqual([['the main checkout', old], { said: old, without: false }, true]);
    expect(await packagesAt(repo, first, first, task)).toEqual(['the main checkout', old]);
  });

  // Proof run 9: the merge of a PR with main needed `recharts`, which no install here had; the one borrowed lacked it,
  // and the gate said "test (merged with main) failed" of two good PRs. No install matches the lockfile: install.
  onHost('installs from the checkout’s own lockfile when no install here matches it — never borrows a stale one', async () => {
    const repo = await tempRepo();
    writeFileSync(join(repo, 'package.json'), '{"name":"app","version":"1.0.0","dependencies":{}}\n');
    writeFileSync(join(repo, 'package-lock.json'), '{"name":"app","version":"1.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"app","version":"1.0.0","dependencies":{}}}}\n');
    commitAll(repo, 'a lockfile');
    const stale = join(await mkdtemp(join(tmpdir(), 'briefy-task-')), 'wt');
    gitIn(repo, ['worktree', 'add', '-q', '--detach', stale, 'HEAD~1']);
    mkdirSync(join(stale, 'node_modules', 'old-only'), { recursive: true });
    writeFileSync(join(stale, 'node_modules', '.package-lock.json'), '{}');
    const out = await cutAt(repo);
    expect(existsSync(join(out.value.dir, 'node_modules', 'old-only'))).toBe(false);
    await out.value.drop();
    // The folder it was cut in goes too.
    expect(existsSync(dirname(out.value.dir))).toBe(false);
  }, 60_000);

  // Husky's `core.hooksPath` is a folder the branch itself holds, and `git worktree add` must not run its post-checkout
  // — outside any jail, as the user, before a single check or film has started.
  it('is cut with none of the tree’s hooks run', async () => {
    const repo = await tempRepo();
    const ran = join(dirname(tmpdir()), `hook-ran-${String(process.pid)}`);
    mkdirSync(join(repo, '.husky'));
    writeFileSync(join(repo, '.husky', 'post-checkout'), `#!/bin/sh\ntouch ${JSON.stringify(ran)}\n`);
    chmodSync(join(repo, '.husky', 'post-checkout'), 0o755);
    gitIn(repo, ['config', 'core.hooksPath', '.husky']);
    commitAll(repo, 'a hook the branch holds');
    const out = await checkoutAt(git, repo, 'HEAD');
    if (out.ok) await out.value.drop();
    expect([out.ok, existsSync(ran)]).toEqual([true, false]);
  });

  // Code nobody has read runs in it: the daemon's git there goes by the git dir the repo names for it.
  it('is the daemon’s to read only by the git dir its repo names, from the cut until it is dropped', async () => {
    const repo = await tempRepo();
    const out = await checkoutAt(git, repo, 'HEAD', { packages: false });
    if (!out.ok) throw new Error(out.error);
    const cut = await workerTree(out.value.dir);
    writeFileSync(join(out.value.dir, '.git'), `gitdir: ${join(await tempRepo(), '.git')}\n`);
    const read = await daemonGit(out.value.dir, ['rev-parse', 'HEAD']);
    await out.value.drop();
    expect(dirname(dirname(out.value.dir))).toBe(realpathSync(paths.checks));
    expect([cut, read.ok, !read.ok && read.error.message.includes(SIGNPOST_MOVED), await workerTree(out.value.dir)]).toEqual([true, false, true, false]);
  });

  // A daemon that ended before it could drop one leaves it to the next, which finds no process of that pid.
  it('names its maker and its repo, so the next start takes back what a stopped daemon left', async () => {
    const repo = await tempRepo(), out = await checkoutAt(git, repo, 'HEAD', { packages: false });
    if (!out.ok) throw new Error(out.error);
    const next = { pid: process.pid + 1, start: 1 }, row = { pid: next.pid, ppid: 1, kb: 0, start: 1, mark: null, name: 'briefy' };
    const m = { self: next, reads: 1, everyMs: 0, table: () => Promise.resolve(ok([row])), cwdsOf: () => Promise.resolve(new Map([[next.pid, '/']])) };
    const home = dirname(out.value.dir);
    expect(await dropEndedCopies(paths.checks, m)).toContain(basename(home));
    expect([existsSync(home), gitIn(repo, ['worktree', 'list']).split('\n').length]).toEqual([false, 1]);
  });

  // The home is closed to its gate's jail: what it reads of the repo is named to it, never written, the rest stays closed.
  it('gives its gate’s jail the repo’s store and installed folders to read, and none of its git dir to write', async () => {
    const repo = await tempRepo(), out = await cutAt(repo), git = gitWritableOf(out.value.dir);
    await out.value.drop();
    const common = realpathSync(join(repo, '.git')), at = realpathSync(repo);
    expect([git.writable, git.guarded, git.linked?.includes(common), git.linked?.includes(join(at, 'node_modules')), git.linked?.some((p) => p === at)]).toEqual([[], [common, join(out.value.dir, '.git')], true, true, false]);
    expect(gitWritableOf(out.value.dir)).toEqual({ writable: [], guarded: [] });
  });
});

// Proof run 22: the goal's checkout had no packages, and its test and typecheck failed on a green branch — every run.
describe("a goal's checkout, before its branch is checked", () => {
  it('makes its own install when the only sibling install is a link elsewhere', async () => {
    const repo = await tempRepo();
    writeFileSync(join(repo, 'package-lock.json'), '{}');
    commitAll(repo, 'a lockfile');
    const elsewhere = join(await mkdtemp(join(tmpdir(), 'briefy-install-')), 'node_modules');
    const goal = await goalBeside(repo, elsewhere);
    // Stand in for npm: the jail cannot start the nested sandbox a fresh install needs.
    const install = vi.spyOn(verifier, 'command').mockImplementation(async (dir, name) => {
      await mkdir(join(dir, 'node_modules'), { recursive: true });
      return { name, ok: true, evidence: 'installed' };
    });
    try {
      await reinstallIn(git, repo, goal);
      const folder = lstatSync(join(goal, 'node_modules'));
      expect([folder.isDirectory(), folder.isSymbolicLink()]).toEqual([true, false]);
      expect(await installsFor(git, repo, { name: 'node_modules', dir: goal })).toEqual({ exact: null, any: null });
    } finally {
      install.mockRestore();
    }
  });

  it('lets go of a link to an install that lacks what the tasks added, never following it, and takes the main checkout’s alone', async () => {
    const repo = await tempRepo();
    // The pattern git reads as "not ignored" for a link: the test is what git tracks.
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
    commitAll(repo, 'ignore installs');
    const goal = await goalBeside(repo);
    const owners = join(await mkdtemp(join(tmpdir(), 'briefy-owner-')), 'node_modules');
    mkdirSync(join(owners, 'old-only'), { recursive: true });
    symlinkSync(owners, join(goal, 'node_modules'));
    expect(await reinstallIn(git, repo, goal)).toEqual({ said: 'the checks ran without node_modules: the main checkout has none finished, and nor does this work', without: true });
    expect([existsSync(join(goal, 'node_modules')), existsSync(join(owners, 'old-only'))]).toEqual([false, true]);
    installedInMain(repo);
    expect(await reinstallIn(git, repo, goal)).toEqual({ said: 'the checks ran on the main checkout\'s node_modules, which may not be the one this work names', without: false });
    expect([existsSync(join(goal, 'node_modules', 'clean', 'from')), existsSync(join(goal, 'node_modules', 'vite'))]).toEqual([true, false]);
  });

  it('takes its own finished install again where Briefy can make none and the main checkout has none', async () => {
    const repo = await tempRepo(), goal = await installedCheckout(repo);
    expect([await reinstallIn(git, repo, goal), existsSync(join(goal, 'node_modules', 'vite', 'bin', 'vite.js'))]).toEqual([{ said: OWN_SAID, without: false }, true]);
  });

  it('takes a finished install over the folder a typecheck left, and keeps an install the branch tracks', async () => {
    const repo = await tempRepo();
    mkdirSync(join(repo, '.venv'));
    writeFileSync(join(repo, '.venv', 'kept'), 'the branch’s own\n');
    commitAll(repo, 'a tracked venv');
    const goal = await goalBeside(repo);
    installedInMain(repo);
    // `tsc -b` in a Vite app writes its build info to `node_modules/.tmp`: a folder, and no install.
    mkdirSync(join(goal, 'node_modules', '.tmp'), { recursive: true });
    await reinstallIn(git, repo, goal);
    expect([existsSync(join(goal, 'node_modules', 'clean', 'from')), existsSync(join(goal, '.venv', 'kept'))]).toEqual([true, true]);
  });
});
