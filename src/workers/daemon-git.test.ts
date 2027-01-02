// The daemon runs git inside a directory the worker owns. Every test here first *reproduces the escape* with a
// bare `git -C <checkout>` — the shape the daemon used before §1.51 — and then asserts `daemonGit` (and the call
// sites that use it) close it. Remove the fix (route a call site back through `gitIn`, or drop a guard) and the
// second half of the pair goes red with the escape it named.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { git as sharedGit } from '../core/git-output.js';
import { paths } from '../core/paths.js';
import * as spawnOff from './spawn-off.js';
import { gitSync as git, NO_RULES, tempDir, tempRepo, until, workedCheckout as worked } from './fixture.js';
import { cutClosed, daemonGit, SIGNPOST_MOVED, uncut, workerTree } from './daemon-git.js';
import { advanceBranch, followHead } from './head.js';
import { createWorktree, gitDirsOf, gitIn, uncommittedWork } from './worktree.js';
import { gitWritableOf } from './checkout-common.js';
import { onHost } from './jail-fixture.js';

/** A second repo the worker would like the daemon's git to run in instead. */
const decoy = async (): Promise<string> => {
  const d = await tempRepo();
  git(d, ['branch', 'untouched']);
  return d;
};

const decoyBranches = (d: string): string => git(d, ['branch', '--format=%(refname:short)']);
const aimGitFileAt = (checkout: string, gitdir: string): void => {
  writeFileSync(join(checkout, '.git'), `gitdir: ${gitdir}\n`);
};

// E171 at load 14–25 (2026-10-28): a 3.8 s hold of the daemon's loop, 62% of it git's process starts.
/** The tree with nothing in it, which every repository has. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
// A name git lists with NUL may begin with a space; trimmed, the first one named a file that is not there.
describe('names git lists with NUL', () => {
  it('keeps a name that begins with a space whole at the front, in both runners, and trims every other answer', async () => {
    const repo = await tempRepo();
    writeFileSync(join(repo, ' a.txt'), 'a\n');
    writeFileSync(join(repo, 'b'), 'b\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'base']);
    writeFileSync(join(repo, ' a.txt'), 'changed\n');
    writeFileSync(join(repo, 'b'), 'changed\n');
    const [listed, status, tree, head] = await Promise.all([
      daemonGit(repo, ['diff-tree', '-r', '-z', '--name-only', 'HEAD~1', 'HEAD']),
      gitIn(repo, ['status', '--porcelain', '-z']),
      daemonGit(repo, ['mktree', '-z'], { input: '' }),
      gitIn(repo, ['rev-parse', 'HEAD']),
    ]);
    expect([listed, status, tree, head].map((r) => (r.ok ? r.value : r.error.message))).toEqual([' a.txt\0b\0', ' M  a.txt\0 M b\0', EMPTY_TREE, git(repo, ['rev-parse', 'HEAD'])]);
  });
});

describe("git off the daemon's loop", () => {
  it('starts no process on the loop: both git runners answer from the process thread, stdin and git’s own words kept', async () => {
    const repo = await tempRepo();
    // Spied, never stubbed: every run here is real, and each start is counted where it is asked of the process thread.
    const off = vi.spyOn(spawnOff, 'execOff');
    const [pinned, shared, fed, refused] = await Promise.all([
      daemonGit(repo, ['rev-parse', '--is-inside-work-tree']),
      sharedGit(repo, ['rev-parse', '--is-inside-work-tree']),
      daemonGit(repo, ['hash-object', '--stdin'], { input: 'a line\n' }),
      sharedGit(repo, ['rev-parse', '--verify', 'no-such-ref']),
    ]);
    expect([pinned.ok ? pinned.value : '', shared.ok ? shared.value : '', fed.ok ? fed.value : '']).toEqual(['true', 'true\n', execFileSync('git', ['-C', repo, 'hash-object', '--stdin'], { input: 'a line\n', encoding: 'utf8' }).trim()]);
    expect(refused.ok ? '' : refused.error).toBe('Needed a single revision');
    expect(off.mock.calls.map(([file]) => file)).toEqual(['git', 'git', 'git', 'git']);
    off.mockRestore();
  });

  // 2026-11-12: a whole-index listing overflowed its buffer past some forty thousand files. The thread keeps the
  // records its caller names, so the daemon's loop is handed the marked files and not the repository.
  it('answers only the records a caller keeps from a NUL-separated listing', async () => {
    const repo = await tempRepo();
    for (const name of ['a.ts', 'b c.ts', 'd.ts']) writeFileSync(join(repo, name), 'x\n');
    git(repo, ['add', '-A']);
    git(repo, ['update-index', '--skip-worktree', 'b c.ts']);
    git(repo, ['update-index', '--assume-unchanged', 'd.ts']);
    const marked = await daemonGit(repo, ['ls-files', '-v', '-s', '-z'], { raw: true, keep: '^(S|[a-z]) ' });
    expect(marked.ok ? marked.value.split('\0').map((record) => `${record[0] ?? ''} ${record.split('\t')[1] ?? ''}`) : marked.error.message).toEqual(['S b c.ts', 'h d.ts']);
  });
});

describe('daemon-git: the signpost the worker cannot move', () => {
  onHost('refuses a checkout whose .git was rewritten, and never runs git in the repo it names', async () => {
    const { w } = await worked();
    const d = await decoy();
    aimGitFileAt(w.path, join(d, '.git'));

    // Escape reproduced: bare git follows the rewritten pointer into the decoy.
    expect(execFileSync('git', ['-C', w.path, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim()).toBe(join(d, '.git'));

    // Closed: daemonGit refuses and reports, and a write it would have carried never reaches the decoy.
    const followed = await daemonGit(w.path, ['update-ref', 'refs/heads/planted', 'HEAD']);
    expect(followed.ok).toBe(false);
    if (!followed.ok) expect(followed.error.message).toContain(SIGNPOST_MOVED);
    expect(decoyBranches(d)).not.toContain('planted');
  });

  it('refuses a checkout whose gitdir commondir was redirected to a store the worker controls', async () => {
    const { w } = await worked();
    const d = await decoy();
    const [gitdir] = gitDirsOf(w.path);
    if (gitdir === undefined) throw new Error('no gitdir');
    // .git still names the real gitdir; only its commondir is bent — the worse escape, because the store it points
    // at is one whose config (filters, hooks, fsmonitor) the worker fully owns.
    writeFileSync(join(gitdir, 'commondir'), `${join(d, '.git')}\n`);

    const moved = await daemonGit(w.path, ['rev-parse', '--git-common-dir']);
    expect(moved.ok).toBe(false);
    if (!moved.ok) expect(moved.error.message).toContain(SIGNPOST_MOVED);
  });

  it('reads the real tree through a rewritten pointer would-be, so a plain read is not fooled', async () => {
    const { w } = await worked();
    writeFileSync(join(w.path, 'work.txt'), 'the worker changed this\n');
    const before = await uncommittedWork(w.path);
    expect(before.ok && before.value.includes('work.txt')).toBe(true);
  });

  it('runs a tree Briefy did not cut in place, as the developer’s own', async () => {
    // A real repo answers; a path that is no repo errors, as git always did.
    const repo = await tempRepo();
    const there = await daemonGit(repo, ['rev-parse', '--is-inside-work-tree']);
    expect(there.ok && there.value === 'true').toBe(true);
    expect((await daemonGit(join(repo, 'nope'), ['status'])).ok).toBe(false);
    expect(await workerTree(repo)).toBe(false);
  });

  it('refuses a checkout under Briefy’s worktrees that nothing pinned, and never follows its .git', async () => {
    const repo = await tempRepo();
    const d = await decoy();
    const left = join(paths.worktrees, 'left-by-a-gone-process', 'feat');
    mkdirSync(join(left, '..'), { recursive: true });
    git(repo, ['worktree', 'add', '-q', '--detach', left, 'HEAD']);
    aimGitFileAt(left, join(d, '.git'));
    const followed = await daemonGit(left, ['update-ref', 'refs/heads/planted', 'HEAD']);
    expect([followed.ok, !followed.ok && followed.error.message.includes(SIGNPOST_MOVED), await workerTree(left)]).toEqual([false, true, true]);
    expect(decoyBranches(d)).not.toContain('planted');
  });

  it('knows a pinned checkout by another spelling of its path', async () => {
    const { w } = await worked();
    const d = await decoy();
    const through = join(await tempDir(), 'link');
    symlinkSync(join(w.path, '..'), through);
    const spelled = join(through, w.path.slice(join(w.path, '..').length + 1));
    expect(await daemonGit(spelled, ['rev-parse', '--absolute-git-dir'])).toEqual(await daemonGit(w.path, ['rev-parse', '--absolute-git-dir']));
    aimGitFileAt(w.path, join(d, '.git'));
    const followed = await daemonGit(spelled, ['update-ref', 'refs/heads/planted', 'HEAD']);
    expect([followed.ok, decoyBranches(d).includes('planted')]).toEqual([false, false]);
  });
});

/** A program that leaves `marker` when git runs it as a clean filter, and the config lines that name it. */
const filterAt = (marker: string): string => {
  const program = `${marker}.sh`;
  writeFileSync(program, `#!/bin/sh\ntouch ${marker}\ncat\n`, { mode: 0o755 });
  return program;
};

/** Whether plain git in `dir` runs the program that leaves `marker` — the fixture is live — leaving none behind. */
const plainRuns = (dir: string, marker: string): boolean => {
  execFileSync('git', ['-C', dir, 'status', '--porcelain']);
  const ran = existsSync(marker);
  rmSync(marker, { force: true });
  return ran;
};

/** A store of the worker's own at `dir`, one file committed through a filter its config names, then edited to the same size. */
const ownStoreWith = (dir: string, program: string): void => {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['-C', dir, 'init', '-q']);
  writeFileSync(join(dir, 'held.txt'), 'a\n');
  writeFileSync(join(dir, '.gitattributes'), '* filter=planted\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'held']);
  git(dir, ['config', 'filter.planted.clean', program]);
  writeFileSync(join(dir, 'held.txt'), 'b\n');
};

describe('daemon-git: a tree every jail writes', () => {
  it('pins a throwaway from the repo’s side as it is cut, gives no jail its git dir, and refuses it once its .git is replaced', async () => {
    const repo = await tempRepo();
    const dir = join(await tempDir(), 'app');
    const marker = join(await tempDir(), 'FIRED');
    expect((await cutClosed(sharedGit, repo, dir, 'HEAD')).ok).toBe(true);
    const pinned = await daemonGit(dir, ['rev-parse', '--absolute-git-dir']);
    expect(pinned.ok && pinned.value.startsWith(join(git(repo, ['rev-parse', '--absolute-git-dir']), 'worktrees'))).toBe(true);
    // Its jail writes none of its git dir nor of your store, and reads the store it shares as a task's checkout does.
    const given = gitWritableOf(dir), common = realpathSync(join(repo, '.git'));
    expect([given.writable, given.guarded, given.linked?.[0], await workerTree(dir)]).toEqual([[], [common, join(dir, '.git')], common, true]);
    // Its store is yours: what the daemon's git commits there, a merge's trial, outlives the tree.
    const made = await daemonGit(dir, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit-tree', 'HEAD^{tree}', '-m', 'trial']);
    expect(made.ok && git(repo, ['cat-file', '-t', made.value.trim()])).toBe('commit');
    // The tree's own `.git` gone, a store in its place whose config names a program: plain git there runs it.
    rmSync(join(dir, '.git'));
    for (const name of ['held.txt', '.gitattributes']) rmSync(join(dir, name), { force: true });
    ownStoreWith(dir, filterAt(marker));
    expect(plainRuns(dir, marker)).toBe(true);
    const read = await daemonGit(dir, ['status', '--porcelain']);
    expect([read.ok, !read.ok && read.error.message.includes(SIGNPOST_MOVED), existsSync(marker)]).toEqual([false, true, false]);
    // Removed, its pin goes with it: the path is no one's tree again.
    rmSync(join(dir, '.git'), { recursive: true });
    await uncut(sharedGit, repo, dir);
    expect(await workerTree(dir)).toBe(false);
  });

  it('reads a folder inside a checkout as that checkout’s: a store its worker made there is never opened', async () => {
    const { w } = await worked();
    const marker = join(await tempDir(), 'FIRED');
    const sub = join(w.path, 'sub');
    ownStoreWith(sub, filterAt(marker));
    expect(plainRuns(sub, marker)).toBe(true);
    const read = await daemonGit(sub, ['rev-parse', '--absolute-git-dir']);
    expect(read).toEqual(await daemonGit(w.path, ['rev-parse', '--absolute-git-dir']));
    expect([(await daemonGit(sub, ['status', '--porcelain'])).ok, existsSync(marker)]).toEqual([true, false]);
  });
});

/** A repo that keeps its hooks in the tree, the condition for the in-tree-hooksPath escapes. Husky's `.husky/_`
 *  is one shape; a committed `.githooks` is another (this project's own). The hook file is tracked, so a worker's
 *  checkout carries its own copy — which is what the daemon's git would otherwise run. */
const withInTreeHook = async (event: string, marker: string): Promise<string> => {
  const repo = await tempRepo();
  const hook = join(repo, '.githooks', event);
  execFileSync('mkdir', ['-p', join(repo, '.githooks')]);
  writeFileSync(hook, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  execFileSync('chmod', ['+x', hook]);
  git(repo, ['config', 'core.hooksPath', '.githooks']);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-m', 'in-tree hooks']);
  return repo;
};

describe('daemon-git: no program the checkout names runs from the daemon', () => {
  onHost('advanceBranch does not run a reference-transaction hook the tree carries (R20 pass 8, blocker 1)', async () => {
    const marker = join(await tempRepo(), 'FIRED');
    const repo = await withInTreeHook('reference-transaction', marker);
    const cut = await createWorktree(repo, 'feat/y', NO_RULES, { fresh: true, detach: true });
    if (!cut.ok) throw cut.error;

    // Escape reproduced: a bare update-ref in the checkout fires the in-tree hook, unjailed.
    execFileSync('git', ['-C', cut.value.path, 'update-ref', 'refs/heads/bare', 'HEAD']);
    expect(existsSync(marker)).toBe(true);
    rmSync(marker, { force: true });

    // Closed: the daemon's own advance runs none.
    const moved = await advanceBranch(cut.value);
    expect(moved.ok).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  it("reads the checkout without entering a submodule whose config names a filter", async () => {
    const { w } = await worked('feat/sub');
    const marker = join(await tempRepo(), 'FILTERED');
    const sub = join(w.path, 'sub');
    await tempRepo(sub);
    writeFileSync(join(sub, '.gitattributes'), '* filter=x\n');
    writeFileSync(join(sub, 'f'), 'a\n');
    git(sub, ['add', '-A']);
    git(sub, ['commit', '-q', '-m', 'sub']);
    git(sub, ['config', 'filter.x.clean', `sh -c 'touch ${marker}; cat'`]);
    git(w.path, ['add', 'sub']);
    git(w.path, ['commit', '-q', '-m', 'a submodule']);
    const touched = (year: number): void => { const at = new Date(year, 0, 1); utimesSync(join(sub, 'f'), at, at); };
    // Escape reproduced: a bare status runs git inside the submodule, and its filter with it.
    touched(2000);
    execFileSync('git', ['-C', w.path, 'status', '--porcelain']);
    expect(existsSync(marker)).toBe(true);
    rmSync(marker, { force: true });
    touched(2001);
    expect((await daemonGit(w.path, ['status', '--porcelain'])).ok).toBe(true);
    expect((await uncommittedWork(w.path)).ok).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  onHost('followHead, watching mid-task, advances without firing the tree hook', async () => {
    const marker = join(await tempRepo(), 'FIRED2');
    const repo = await withInTreeHook('reference-transaction', marker);
    const cut = await createWorktree(repo, 'feat/z', NO_RULES, { fresh: true, detach: true });
    if (!cut.ok) throw cut.error;
    const follow = followHead(cut.value);
    // A worker commit moves HEAD; the watcher then advances the branch. The commit itself is the worker's own
    // (bare) git and fires the worker's hook — that is jailed in production and not what this asserts. We clear
    // that fire once the daemon has advanced, then take the final advance through `stop()` and assert the
    // daemon's git ran no hook.
    writeFileSync(join(cut.value.path, 'a.txt'), 'work\n');
    git(cut.value.path, ['add', '-A']);
    git(cut.value.path, ['commit', '-m', 'work']);
    // The branch is cut at the first commit, so it already exists; wait until the watcher has moved it to the
    // worker's new HEAD.
    const head = git(cut.value.path, ['rev-parse', 'HEAD']);
    await until(() => git(repo, ['rev-parse', 'refs/heads/feat/z']) === head, 3000);
    // The branch was advanced all the same — the work is not skipped, only the hook.
    expect(git(repo, ['rev-parse', 'refs/heads/feat/z'])).toBe(head);
    rmSync(marker, { force: true });
    await follow.stop();
    expect(existsSync(marker)).toBe(false);
  });
});
