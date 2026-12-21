import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gitSync as git, NO_RULES, tempRepo } from './fixture.js';
import { daemonGit, pinnedDirs } from './daemon-git.js';
import { createWorktree, gitWritableOf } from './worktree.js';

/** A pinned checkout with its own store, and git run in it as its worker's git is: objects to the own store alone. */
const workerCheckout = async () => {
  const repo = await tempRepo();
  const cut = await createWorktree(repo, 'feat/store', NO_RULES, { fresh: true, detach: true });
  if (!cut.ok) throw cut.error;
  const { store } = gitWritableOf(cut.value.path);
  if (store === undefined) throw new Error('a linked checkout has its own store');
  const asWorker = (args: readonly string[], input?: string): string =>
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: cut.value.path, encoding: 'utf8', env: { ...process.env, GIT_OBJECT_DIRECTORY: store.own, GIT_ALTERNATE_OBJECT_DIRECTORIES: store.shared }, ...(input === undefined ? {} : { input }) }).trim();
  const shared = (id: string): boolean => {
    try {
      git(repo, ['cat-file', '-e', id]);
      return true;
    } catch {
      return false;
    }
  };
  return { repo, wt: cut.value.path, store, asWorker, shared };
};

const packsIn = (objects: string): readonly string[] => readdirSync(join(objects, 'pack')).filter((name) => name.endsWith('.idx'));

describe("a worker's own object store", () => {
  it('brings a commit into the shared store before the daemon reads the checkout, and only once', async () => {
    const { repo, wt, store, asWorker, shared } = await workerCheckout();
    writeFileSync(join(wt, 'b.txt'), 'b');
    asWorker(['add', 'b.txt']);
    asWorker(['commit', '-qm', 'inside']);
    const head = asWorker(['rev-parse', 'HEAD']);
    expect(shared(head)).toBe(false);
    expect(await daemonGit(wt, ['log', '-1', '--format=%s'])).toEqual({ ok: true, value: 'inside' });
    expect(shared(head)).toBe(true);
    expect(git(repo, ['fsck', '--no-progress', '--no-dangling'])).toBe('');
    const packs = packsIn(store.shared);
    await daemonGit(wt, ['status', '--porcelain']);
    expect(packsIn(store.shared)).toEqual(packs);
  });

  it('names each object by its own hash, so a file under another object’s name stands for nothing', async () => {
    const { wt, store, asWorker, shared } = await workerCheckout();
    const real = asWorker(['hash-object', '-w', '--stdin'], 'real\n');
    const planted = asWorker(['hash-object', '-w', '--stdin'], 'planted\n');
    // The planted content, filed under an id it does not hash to, for one the shared store does not hold yet.
    const claimed = asWorker(['hash-object', '--stdin'], 'claimed\n');
    mkdirSync(join(store.own, claimed.slice(0, 2)), { recursive: true });
    copyFileSync(join(store.own, planted.slice(0, 2), planted.slice(2)), join(store.own, claimed.slice(0, 2), claimed.slice(2)));
    expect((await daemonGit(wt, ['rev-parse', 'HEAD'])).ok).toBe(true);
    expect([shared(real), shared(planted), shared(claimed)]).toEqual([true, true, false]);
    expect(pinnedDirs(wt)?.gitdir).toBe(join(store.own, '..'));
  });
});
