// Briefy's own setup of a folder's safety net (the owner, 2026-11-30): the room it needs is asked before anything is
// written, and a stop before the first commit takes back what it made — `git add` over a big folder included.
import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createCancellation } from '../core/abort.js';
import { CANCELLED } from './dispatch.js';
import { initRepo, roomForSetup } from './init-repo.js';
import type { Inspection } from './inspect.js';
import { plainFolder } from './task-fixture.js';

const MB = 1024 ** 2;
const seen = (bytes: number): Inspection => ({ probed: true, takes: 3, skips: [], protected: [], risky: [], nested: [], ignore: 'node_modules/\n', bytes });
/** A plain folder with enough in it to keep `git add` busy hashing for a while: random bytes do not compress. */
const bigFolder = (): string => {
  const root = plainFolder();
  for (const f of ['big-1.bin', 'big-2.bin']) writeFileSync(join(root, f), randomBytes(48 * MB));
  return root;
};
/** Briefy's setup of `root` stopped once `git add` holds the index: whether it held it then. */
const stoppedDuringAdd = async (root: string): Promise<boolean> => {
  const scope = createCancellation();
  const lock = join(root, '.git', 'index.lock');
  const made = scope.enter(() => initRepo(root, seen(0), 'fresh'));
  for (let tries = 0; !existsSync(lock) && tries < 2000; tries += 1) await new Promise((done) => setTimeout(done, 2));
  const during = existsSync(lock);
  scope.stop(new Error(CANCELLED));
  await expect(made).rejects.toThrow(CANCELLED);
  return during;
};
const oneDisk = (free: number) => ({ disk: () => Promise.resolve(1), free: () => Promise.resolve(free) });

describe('the room a safety net needs', () => {
  it('counts git’s copy and the task’s own copy on one disk, and writes nothing when short', async () => {
    const root = plainFolder();
    const made = await initRepo(root, seen(600 * MB), 'fresh', { disks: oneDisk(1000 * MB), work: root });
    expect(made.ok ? '' : made.error).toContain('the folder needs 1.2 GB — 600.0 MB for its safety net (git) and 600.0 MB for the task’s own copy — and the disk has 1000.0 MB free');
    expect([existsSync(join(root, '.git')), existsSync(join(root, '.gitignore')), readdirSync(root).length]).toEqual([false, false, 3]);
  });

  it('fits where only the safety net is on the folder’s disk and the checkouts have their own', async () => {
    const work = plainFolder();
    const disks = { disk: (p: string) => Promise.resolve(p === work ? 2 : 1), free: () => Promise.resolve(1000 * MB) };
    expect(await roomForSetup('/f', 600 * MB, disks, work)).toBeNull();
    expect(await roomForSetup('/f', 600 * MB, oneDisk(1000 * MB), work)).toContain('1.2 GB');
  });
});

describe('a stop before the first commit', () => {
  it('kills git add, and takes back the .git and .gitignore Briefy made', async () => {
    const root = bigFolder();
    const during = await stoppedDuringAdd(root);
    expect([during, existsSync(join(root, '.git')), existsSync(join(root, '.gitignore')), readdirSync(root).length]).toEqual([true, false, false, 5]);
  });

  // The read of #552: a stop before the index was read removed the person's staged index, and their lock with it.
  it('leaves your own unborn repo’s index and lock as they were', async () => {
    const root = plainFolder();
    execFileSync('git', ['init', '-q', root]);
    execFileSync('git', ['-C', root, 'add', 'a.txt']);
    writeFileSync(join(root, '.git', 'index.lock'), '');
    const scope = createCancellation();
    // Stopped as soon as it starts: before anything is staged.
    const made = scope.enter(() => initRepo(root, seen(0), 'unborn'));
    scope.stop(new Error(CANCELLED));
    await expect(made).rejects.toThrow(CANCELLED);
    const staged = execFileSync('git', ['-C', root, 'ls-files', '--cached'], { encoding: 'utf8' }).trim().split('\n');
    expect([staged, existsSync(join(root, '.git', 'index.lock')), existsSync(join(root, '.gitignore'))]).toEqual([['a.txt'], true, false]);
  });

  // The read of #552: `fresh` covers a leftover `.git` git does not know, and a stop removed it whole.
  it('never removes a .git it did not make, stopped during git add', async () => {
    const root = bigFolder();
    mkdirSync(join(root, '.git', 'objects'), { recursive: true });
    mkdirSync(join(root, '.git', 'refs'));
    await stoppedDuringAdd(root);
    expect([existsSync(join(root, '.git', 'objects')), existsSync(join(root, '.gitignore')), readdirSync(root).length]).toEqual([true, false, 6]);
  });

  it('keeps a stop that comes after the first commit off it', async () => {
    const root = plainFolder();
    const scope = createCancellation();
    const made = await scope.enter(() => initRepo(root, seen(0), 'fresh'));
    scope.stop(new Error(CANCELLED));
    expect([made.ok, existsSync(join(root, '.git')), existsSync(join(root, '.gitignore'))]).toEqual([true, true, true]);
  });
});
