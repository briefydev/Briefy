// A throwaway checkout: one commit cut detached beside the developer's own, with the repo's installed packages
// linked in rather than installed again (an install per use would cost more than the use), and removed after. The
// gate runs a merge's checks in one (`merge-after.ts`): code nobody has read, in a jail, that may not write the
// developer's checkout or their packages. A merge into your checkout is made in one too, its trial (`merge-into.ts
// landHere`), so a red gate never touches your branch.
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { removeTree } from '../core/files.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { paths } from '../core/paths.js';
import { mainCheckoutOf } from '../core/repo.js';
import { ok, type Result } from '../core/result.js';
import { cutClosed, uncut } from '../workers/daemon-git.js';
import { packagesFor, regiven, type Packages } from '../workers/check-packages.js';
import { type Git as Runner } from '../workers/deps.js';
import { detectJailBackend, jailFor } from '../workers/jail.js';
import { gitWritableOf } from '../workers/checkout-common.js'; import { noteRepo, openCheckout, type Throwaway } from '../workers/shared-checks.js'; import { copyName } from '../workers/left-copies.js';
import { installArgs, PACKAGE_LOCKS } from '../workers/kept-install.js';
import { command } from './verify.js';

/** The caller's git, whose failure is said in words. */
type Git = Runner<string>;

/** A clean install from a checkout's own lockfile, jailed as a worker's is, the package managers' caches warm and writable.
 *  Also what gives a task's or a room's new checkout its packages, where none is kept for it (`workers/kept-install.ts`,
 *  set as the daemon boots); `caches`, for the checks' (`check-packages.ts`): the one
 *  place beside the checkout it writes. */
export const freshIn = async (dir: string, caches?: string): Promise<boolean> => {
  const lock = PACKAGE_LOCKS.find((l) => existsSync(join(dir, l))), backend = detectJailBackend(), git = gitWritableOf(dir);
  if (lock === undefined || !backend.ok) return false;
  const jail = jailFor({ backend: backend.value, worktree: dir, ...git, ...(caches === undefined ? {} : { writable: [...git.writable, caches], temps: [caches] }), net: 'https', home: homedir(), denied: [], vendor: [] });
  return (await command(dir, 'install', jail.wrap('/bin/sh', installArgs(lock, caches)))).ok;
};

/** **A goal's branch checked with the packages its own lockfile names**: its checkout holds what it was made with, which lacks
 *  what the tasks added. What it holds of an install git does not track is let go — a link is let go, never followed — and
 *  given again as a throwaway's is (what they are returned); what the branch tracks is its own. Tracked, not ignored, is the test: git calls a link
 *  "not ignored" where the pattern is `node_modules/`. */
export const reinstallIn = (git: Git, repo: string, dir: string): Promise<Packages> => regiven({ git, repo, dir, install: freshIn });

/** A detached checkout of `ref`, with the repo's installed packages linked in; `drop` removes it. `git` is the
 *  caller's runner, handed in: the gate's is the one its merge ran on. `packages: false` for one nothing runs in —
 *  a rebase replay's (`merge-way.ts`), where an install would cost more than the replay. `of` is any checkout of the
 *  repo — a task's too: the cut is made from the main one, which holds the store every commit of theirs is in, and
 *  whose packages the jail can read. `base`: the commit its work lands on, never one a task names. `own`:
 *  the work's own checkout, `of` where none is named (`check-packages.ts`). `shared`: for checks that stand for whole
 *  pieces of work, which run as that work's workers did (`workers/shared-checks.ts`). */
export const checkoutAt = async (git: Git, of: string, ref: string, o: { readonly packages?: boolean; readonly base?: string; readonly own?: string | null | undefined; readonly shared?: true } = {}): Promise<Result<Throwaway, string>> => {
  const repo = mainCheckoutOf(of), open = o.shared === true ? await openCheckout(git, repo, ref, freshIn) : null;
  if (open !== null) return ok(open);
  // Under Briefy's home, which every other jail is denied. Its folder goes with it, spelled as its pin is keyed (`cutClosed`, `gitWritableOf`).
  await mkdir(paths.checks, { recursive: true });
  const home = await realpath(await mkdtemp(join(paths.checks, copyName())));
  await noteRepo(home, repo);
  const dir = join(home, 'app');
  const cut = await cutClosed(git, repo, dir, ref);
  if (!cut.ok) {
    await rm(home, { recursive: true, force: true });
    return cut;
  }
  const has = o.packages === false ? { said: '', without: false } : await packagesFor({ git, repo, dir, own: o.own ?? of, install: freshIn, fresh: { base: o.base, cut: (at) => checkoutAt(git, repo, at, { packages: false }) } });
  return ok({
    dir,
    has,
    drop: async () => {
      await uncut(git, repo, dir);
      // What a gate ran here may still be writing its cache as it goes.
      await removeTree(home);
    },
  });
};
