// A throwaway checkout: what a film's side is served from and what the re-gate runs a merge's checks in — code
// nobody has read, so nothing of it runs while the checkout is cut, and nothing it writes reaches the owner's own.
import { describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { daemonGit, SIGNPOST_MOVED, workerTree } from '../workers/daemon-git.js';
import { commitAll, gitIn, tempRepo } from '../workers/fixture.js';
import { git } from './results.js';
import { checkoutAt, reinstallIn } from './throwaway.js';
import { onHost } from '../workers/jail-fixture.js';
import * as verifier from './verify.js';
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
  // In the jail a write through one link into the owner's `node_modules` is refused, and Vite writes its `.vite` there.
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

  // The owner's run, 2026-09-26: work that lands on GitHub leaves the owner's checkout with no packages, and every film
  // died "the app exited before it answered" — while each task's own checkout had them, installed by its worker.
  // …cloned, never linked: that checkout is under Briefy's home, which the film's jail may list and never read — `vite.js`
  // opened EPERM (run 4). A clone is the throwaway's own files.
  it('clones the packages from a checkout of the repo that has them when the owner’s has none', async () => {
    const repo = await tempRepo();
    // A checkout still installing is passed over, listed first as it is: npm makes `.bin` early (proof run 10 copied
    // one, and main was called red).
    const midway = join(await mkdtemp(join(tmpdir(), 'briefy-task-')), 'wt');
    gitIn(repo, ['worktree', 'add', '-q', '--detach', midway, 'HEAD']);
    mkdirSync(join(midway, 'node_modules', '.bin'), { recursive: true });
    const task = await installedCheckout(repo);
    // A checkout whose install never finished is passed over (the demo of 2026-09-26: an empty node_modules and
    // `vite: command not found`).
    const failed = join(await mkdtemp(join(tmpdir(), 'briefy-task-')), 'wt');
    gitIn(repo, ['worktree', 'add', '-q', '--detach', failed, 'HEAD']);
    mkdirSync(join(failed, 'node_modules', '.tmp'), { recursive: true });
    const out = await cutAt(repo);
    const vite = join(out.value.dir, 'node_modules', 'vite', 'bin', 'vite.js');
    expect([lstatSync(join(out.value.dir, 'node_modules')).isSymbolicLink(), lstatSync(join(out.value.dir, 'node_modules', 'vite')).isSymbolicLink(), existsSync(vite)]).toEqual([false, false, true]);
    await out.value.drop();
    expect(existsSync(join(task, 'node_modules', 'vite', 'bin', 'vite.js'))).toBe(true);
  });

  // #25 and #35, 2026-12-14: main fast-forwarded to a lockfile naming `string-width` and nobody installed it, so the same
  // lockfile text read as the same install — every recheck linked the packages from before it and did not load.
  it('takes the install made from this lockfile, never the owner’s whose lockfile was written after it', async () => {
    const repo = await tempRepo();
    const lock = '{"string-width":"8"}\n';
    writeFileSync(join(repo, 'package-lock.json'), lock);
    commitAll(repo, 'a lockfile nobody installed here');
    mkdirSync(join(repo, 'node_modules', 'old-only'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', '.package-lock.json'), '{}');
    const before = Date.now() / 1000 - 60;
    utimesSync(join(repo, 'node_modules', '.package-lock.json'), before, before);
    // Briefy's own install for that lockfile in a task's checkout: a clone keeps the time it first finished, older still.
    const task = await installedCheckout(repo);
    writeFileSync(join(task, 'node_modules', MADE_FROM), keyOf({ file: join(task, 'package-lock.json'), text: lock }));
    utimesSync(join(task, 'node_modules', '.package-lock.json'), before, before);
    const install = vi.spyOn(verifier, 'command').mockResolvedValue({ name: 'install', ok: false, evidence: 'a stand-in' });
    try {
      const out = await cutAt(repo);
      const at = join(out.value.dir, 'node_modules');
      expect([existsSync(join(at, 'old-only')), existsSync(join(at, 'vite', 'bin', 'vite.js')), install.mock.calls.length]).toEqual([false, true, 0]);
      await out.value.drop();
    } finally {
      install.mockRestore();
    }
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

  // Husky's `core.hooksPath` is a folder the branch itself holds, and `git worktree add` runs its post-checkout —
  // outside any jail, as the owner, before a single check or film has started.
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

  // It lies in the scratch every jail writes: the daemon's git there goes by the git dir the repo names for it.
  it('is the daemon’s to read only by the git dir its repo names, from the cut until it is dropped', async () => {
    const repo = await tempRepo();
    const out = await checkoutAt(git, repo, 'HEAD', { packages: false });
    if (!out.ok) throw new Error(out.error);
    const cut = await workerTree(out.value.dir);
    writeFileSync(join(out.value.dir, '.git'), `gitdir: ${join(await tempRepo(), '.git')}\n`);
    const read = await daemonGit(out.value.dir, ['rev-parse', 'HEAD']);
    await out.value.drop();
    expect([cut, read.ok, !read.ok && read.error.message.includes(SIGNPOST_MOVED), await workerTree(out.value.dir)]).toEqual([true, false, true, false]);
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

  it('lets go of a link to an install that lacks what the tasks added, never following it, and takes a finished one', async () => {
    const repo = await tempRepo();
    // The pattern git reads as "not ignored" for a link: the test is what git tracks.
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
    commitAll(repo, 'ignore installs');
    const goal = await goalBeside(repo);
    const owners = join(await mkdtemp(join(tmpdir(), 'briefy-owner-')), 'node_modules');
    mkdirSync(join(owners, 'old-only'), { recursive: true });
    symlinkSync(owners, join(goal, 'node_modules'));
    await reinstallIn(git, repo, goal);
    expect([lstatSync(join(goal, 'node_modules')).isSymbolicLink(), existsSync(join(goal, 'node_modules', 'vite', 'bin', 'vite.js')), existsSync(join(owners, 'old-only'))]).toEqual([false, true, true]);
  });

  it('takes a finished install over the folder a typecheck left, and keeps an install the branch tracks', async () => {
    const repo = await tempRepo();
    mkdirSync(join(repo, '.venv'));
    writeFileSync(join(repo, '.venv', 'kept'), 'the branch’s own\n');
    commitAll(repo, 'a tracked venv');
    const goal = await goalBeside(repo);
    // `tsc -b` in a Vite app writes its build info to `node_modules/.tmp`: a folder, and no install.
    mkdirSync(join(goal, 'node_modules', '.tmp'), { recursive: true });
    await reinstallIn(git, repo, goal);
    expect([existsSync(join(goal, 'node_modules', 'vite', 'bin', 'vite.js')), existsSync(join(goal, '.venv', 'kept'))]).toEqual([true, true]);
  });
});
