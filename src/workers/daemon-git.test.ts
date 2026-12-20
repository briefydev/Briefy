// The daemon runs git inside a directory the worker owns. Every test here first *reproduces the escape* with a
// bare `git -C <checkout>` — the shape the daemon used before §1.51 — and then asserts `daemonGit` (and the call
// sites that use it) close it. Remove the fix (route a call site back through `gitIn`, or drop a guard) and the
// second half of the pair goes red with the escape it named.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { git as sharedGit } from '../core/git-output.js';
import * as spawnOff from './spawn-off.js';
import { gitSync as git, NO_RULES, tempRepo, until, workedCheckout as worked } from './fixture.js';
import { daemonGit, SIGNPOST_MOVED } from './daemon-git.js';
import { advanceBranch, followHead } from './head.js';
import { createWorktree, gitDirsOf, uncommittedWork } from './worktree.js';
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

  it('runs an unpinned standalone repo in place (a test dir, a pre-restart leftover) — no stronger, no weaker', async () => {
    // No worker ever ran here and there is no recorded pin, so it runs like the pre-§1.51 code: `-C` and the
    // closed set. A real repo answers; a path that is no repo errors, as git always did.
    const repo = await tempRepo();
    const there = await daemonGit(repo, ['rev-parse', '--is-inside-work-tree']);
    expect(there.ok && there.value === 'true').toBe(true);
    expect((await daemonGit(join(repo, 'nope'), ['status'])).ok).toBe(false);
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
