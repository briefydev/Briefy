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
import { err, ok, type Result } from '../core/result.js';
import { cutClosed, uncut } from '../workers/daemon-git.js';
import { INSTALLED, packagesFor } from '../workers/check-packages.js';
import { type Git as Runner } from '../workers/deps.js';
import { detectJailBackend, jailFor } from '../workers/jail.js';
import { gitWritableOf } from '../workers/checkout-common.js';
import { PACKAGE_LOCKS } from '../workers/kept-install.js';
import { command } from './verify.js';

type Throwaway = { readonly dir: string; /** What its packages are, where they may not be the ones its lockfile names; '' otherwise. */ readonly said: string; /** It lacks packages it needs: no check of it is to be run. */ readonly bare: boolean; readonly drop: () => Promise<void> };
/** The caller's git, whose failure is said in words. */
type Git = Runner<string>;

/** **No install matches: install, never borrow** (proof run 9, 2026-09-26). The merge of a PR with main needed
 *  `recharts`, which only the merged page's own checkout had — gone once it merged — and the gate borrowed an install
 *  without it: "test (merged with main) failed", twice, and two good PRs were handed back. A clean install from the
 *  checkout's own lockfile, jailed as a worker's install is, the package managers' caches warm and writable. */
const FRESH: Readonly<Record<(typeof PACKAGE_LOCKS)[number], string>> = {
  'package-lock.json': 'npm ci --prefer-offline --no-audit --no-fund',
  'pnpm-lock.yaml': 'pnpm install --frozen-lockfile --prefer-offline',
  'yarn.lock': 'yarn install --frozen-lockfile --prefer-offline',
  'bun.lock': 'bun install --frozen-lockfile',
};
/** Also what gives a task's or a room's new checkout the packages its lockfile names, where none is kept for it
 *  (`workers/kept-install.ts`, set as the daemon boots). */
export const freshIn = async (dir: string): Promise<boolean> => {
  const lock = PACKAGE_LOCKS.find((l) => existsSync(join(dir, l)));
  const backend = detectJailBackend();
  if (lock === undefined || !backend.ok) return false;
  const jail = jailFor({ backend: backend.value, worktree: dir, ...gitWritableOf(dir), net: 'https', home: homedir(), denied: [], vendor: [] });
  return (await command(dir, 'install', jail.wrap('/bin/sh', ['-c', FRESH[lock]]))).ok;
};

/** **A goal's branch checked with the packages its own lockfile names** (proof run 22, 2026-09-30). The goal's checkout
 *  holds what it was made with: nothing in a new project, whose owner has installed nothing, and elsewhere a link to
 *  the owner's install, which lacks what the tasks added. Its test and typecheck failed on every proof run while the
 *  branch was green, and a goal of five merged PRs said "failed". So what it holds of an install git does not track is
 *  let go — a link is let go, never followed — and given again as a throwaway's is (what is said of it returned); what the branch tracks is its own.
 *  Tracked, not ignored, is the test: git calls a link "not ignored" where the pattern is `node_modules/`. */
export const reinstallIn = async (git: Git, repo: string, dir: string): Promise<string> => {
  for (const name of INSTALLED) {
    const tracked = await git(dir, ['ls-files', '--', name]);
    if (tracked.ok && tracked.value.trim() === '') await rm(join(dir, name), { recursive: true, force: true });
  }
  return (await packagesFor({ git, repo, dir, install: freshIn })).said;
};

/** A detached checkout of `ref`, with the repo's installed packages linked in; `drop` removes it. `git` is the
 *  caller's runner, handed in: the gate's is the one its merge ran on. `packages: false` for one nothing runs in —
 *  a rebase replay's (`merge-way.ts`), where an install would cost more than the replay. `of` is any checkout of the
 *  repo — a task's too: the cut is made from the main one, which holds the store every commit of theirs is in, and
 *  whose packages the jail can read. `base`: the commit its work lands on, never one a task names. One that lacks
 *  packages it needs is refused with the reason, but to a caller that takes it `bare`. */
export const checkoutAt = async (git: Git, of: string, ref: string, o: { readonly packages?: boolean; readonly base?: string; readonly bare?: true } = {}): Promise<Result<Throwaway, string>> => {
  const repo = mainCheckoutOf(of);
  // Under Briefy's home, which every other jail is denied. Its folder goes with it, spelled as its pin is keyed (`cutClosed`, `gitWritableOf`).
  await mkdir(paths.checks, { recursive: true });
  const home = await realpath(await mkdtemp(join(paths.checks, 'briefy-checkout-')));
  const dir = join(home, 'app');
  const cut = await cutClosed(git, repo, dir, ref);
  if (!cut.ok) {
    await rm(home, { recursive: true, force: true });
    return cut;
  }
  const has = o.packages === false ? { said: '', bare: false } : await packagesFor({ git, repo, dir, install: freshIn, fresh: { base: o.base, cut: (at) => checkoutAt(git, repo, at, { packages: false }) } });
  const drop = async (): Promise<void> => {
    await uncut(git, repo, dir);
    // What a gate ran here may still be writing its cache as it goes.
    await removeTree(home);
  };
  const said = has.bare ? `could not be checked for want of packages: ${has.said}` : has.said;
  if (!has.bare || o.bare === true) return ok({ dir, said, bare: has.bare, drop });
  await drop();
  return err(said);
};
