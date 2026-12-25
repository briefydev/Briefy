import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from '../core/paths.js';
import { gitSync as git, NO_RULES, tempRepo } from './fixture.js';
import { daemonGit, pinnedDirs } from './daemon-git.js';
import { onHost } from './jail-fixture.js';
import { createWorktree } from './worktree.js';

/** A pinned checkout with its own store, and git run in it as its worker's git is: plain, from the checkout. */
const workerCheckout = async (repoAt = tempRepo) => {
  const repo = await repoAt();
  const cut = await createWorktree(repo, 'feat/store', NO_RULES, { fresh: true, detach: true });
  if (!cut.ok) throw cut.error;
  const pin = pinnedDirs(cut.value.path);
  if (pin === undefined) throw new Error('a checkout Briefy cut is pinned');
  const store = { own: join(pin.gitdir, 'objects'), shared: join(pin.common, 'objects') };
  const asWorker = (args: readonly string[], input?: string): string =>
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: cut.value.path, encoding: 'utf8', ...(input === undefined ? {} : { input }) }).trim();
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

  onHost('gives each git that lists, packs and takes in the objects no key of the daemon’s, and git’s own settings from the environment', async () => {
    const { repo, wt, asWorker, shared } = await workerCheckout();
    asWorker(['commit', '-qm', 'inside', '--allow-empty']);
    asWorker(['repack', '-qadl']);
    const head = asWorker(['rev-parse', 'HEAD']), real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    // In the shared git folder, which the sandbox of these programs reads.
    const bin = join(repo, '.git', 'stand-in'), steps = ['show-index', 'pack-objects', 'index-pack'];
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" $STOPS_AT "*) exit 9;; ${steps.map((step) => `*" ${step} "*`).join('|')}) [ -z "$OPENAI_API_KEY" ] || exit 9;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
    for (const [name, value] of Object.entries({ PATH: `${bin}:${process.env['PATH'] ?? ''}`, OPENAI_API_KEY: 'sk-of-the-daemon', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.abbrev', GIT_CONFIG_VALUE_0: '12' })) vi.stubEnv(name, value);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const taken: boolean[] = [];
    for (const step of [...steps, 'no step']) {
      vi.stubEnv('STOPS_AT', step);
      taken.push((await daemonGit(wt, ['rev-parse', 'HEAD'])).ok && shared(head));
    }
    expect(taken).toEqual([false, false, false, true]);
  });

  it('takes in what the own store packed, and lists only that store, never yours behind it', async () => {
    const { wt, store, asWorker, shared } = await workerCheckout();
    writeFileSync(join(wt, 'c.txt'), 'c');
    asWorker(['add', 'c.txt']);
    asWorker(['commit', '-qm', 'packed']);
    asWorker(['repack', '-q', '-a', '-d', '-l']);
    const head = asWorker(['rev-parse', 'HEAD']);
    expect([packsIn(store.own).length, readdirSync(store.own).filter((name) => /^[0-9a-f]{2}$/u.test(name))]).toEqual([1, []]);
    expect(shared(head)).toBe(false);
    const packs = packsIn(store.shared);
    expect(await daemonGit(wt, ['log', '-1', '--format=%s'])).toEqual({ ok: true, value: 'packed' });
    expect(shared(head)).toBe(true);
    // One pack came in, holding the commit, its tree and its blob, and nothing the shared store already had.
    const added = packsIn(store.shared).filter((name) => !packs.includes(name));
    expect(added).toHaveLength(1);
    const listed = execFileSync('git', ['--git-dir', join(store.shared, '..'), 'show-index'], { input: readFileSync(join(store.shared, 'pack', added[0] ?? '')), encoding: 'utf8' });
    expect(listed.trim().split('\n')).toHaveLength(3);
  });

  // Every sandbox closes Briefy's own home: a repo in it is one the import may not read, whatever stands there.
  onHost('says a store its sandbox may not read, never that it held nothing', async () => {
    const inHome = join(paths.home, `repo-${String(process.pid)}`);
    onTestFinished(() => { rmSync(inHome, { recursive: true, force: true }); });
    const { wt, store, asWorker, shared } = await workerCheckout(async () => { execFileSync('git', ['clone', '-q', await tempRepo(), inHome]); return inHome; });
    writeFileSync(join(wt, 'd.txt'), 'd');
    asWorker(['add', 'd.txt']);
    asWorker(['commit', '-qm', 'unseen']);
    const read = await daemonGit(wt, ['log', '-1', '--format=%s']);
    expect(read.ok ? '' : read.error.message).toContain(`the sandbox may not read ${store.own}`);
    expect(shared(asWorker(['rev-parse', 'HEAD']))).toBe(false);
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
