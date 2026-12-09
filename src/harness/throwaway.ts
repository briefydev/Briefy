// A throwaway checkout: one commit cut detached beside the developer's own, with the repo's installed packages
// linked in rather than installed again (an install per use would cost more than the use), and removed after. A
// film's side is served from one (`pr-video.ts`), and the gate runs a merge's checks in one (`merge-after.ts`):
// both run code nobody has read, in a jail, and neither may write the developer's checkout or their packages. A merge
// into your checkout is made in one too, its trial (`merge-into.ts landHere`), so a red gate never touches your branch.
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { removeTree } from '../core/files.js';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { paths } from '../core/paths.js';
import { mainCheckoutOf } from '../core/repo.js';
import { ok, tryCatch, type Result } from '../core/result.js';
import { CLOSED } from '../workers/daemon-git.js';
import { installsFor, linkInto, markOf, SPREAD, type Git as Runner } from '../workers/deps.js';
import { detectJailBackend, jailFor, real } from '../workers/jail.js';
import { gitWritableOf } from '../workers/worktree.js';
import { PACKAGE_LOCKS } from '../workers/kept-install.js';
import { command } from './verify.js';

const run = promisify(execFile);

/** What a repo installs and never commits: linked into a checkout, not installed again. */
const INSTALLED: readonly string[] = ['node_modules', '.venv'];

/** **Packages from a task's checkout are cloned, never linked** (run 4, 2026-09-26): that checkout lives under
 *  Briefy's home, which the film's jail may list and never read — `vite.js` opened `EPERM` and the app exited 1 on
 *  every PR. A clone is the checkout's own: copy-on-write on APFS (`cp -c`), hard links on Linux, no second copy. */
const CLONE: readonly string[] = process.platform === 'darwin' ? ['-Rc'] : ['-al'];
/** **A copy of an install that held still** (proof run 19, 2026-09-30): a fix's worker ran `npm ci` in the checkout a
 *  film copied from, and npm empties the folder before it installs again — the mark of the last install was still
 *  there while vite went, and the film died "Cannot find package …/vite/index.js". The mark before and after the copy
 *  must be the same one; false where it is not, and the copy is not to be used. */
const cloneIn = async (from: string, dir: string, name: string): Promise<boolean> => {
  const before = markOf(from, name);
  await tryCatch(() => run('cp', [...CLONE, join(from, name), join(dir, name)]));
  return before !== null && markOf(from, name) === before;
};

type Throwaway = { readonly dir: string; readonly drop: () => Promise<void> };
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

/** A copy taken while its install moved is dropped, and the checkout installs its own where it can. */
const freshInstead = async (dir: string, name: string): Promise<void> => {
  await rm(join(dir, name), { recursive: true, force: true });
  if (name === SPREAD) await freshIn(dir);
};

/** **Never a link the jail cannot follow** (S156, 2026-10-16): a link points into the checkout it was made from, and the
 *  jail every run here is in reads nothing under Briefy's home — a probe cut from a task's checkout linked its packages
 *  from there, and every planted run said "did not load". A checkout under that home is cloned from, as any other
 *  checkout of the repo is. */
const linkable = (repo: string): boolean => {
  const [at, briefy] = [real(repo), real(paths.home)];
  return at !== briefy && !at.startsWith(`${briefy}${sep}`);
};

/** What `dir`, a checkout of the repo, has not got of its installs, given: an install whose lockfile is this one's,
 *  else a clean one from its own lockfile, else any that finished. */
const provide = async (git: Git, repo: string, dir: string): Promise<void> => {
  for (const name of INSTALLED.filter((n) => !existsSync(join(dir, n)))) {
    const has = await installsFor(git, repo, { name, dir });
    if (has.exact === null && name === SPREAD && (await freshIn(dir))) continue;
    // A clean install that failed leaves half a folder, and a clone copied into it nests beside what is missing.
    await rm(join(dir, name), { recursive: true, force: true });
    const from = has.exact ?? has.any;
    if (from === repo && linkable(repo)) await linkInto(repo, dir, name);
    else if (from !== null && !(await cloneIn(from, dir, name))) await freshInstead(dir, name);
  }
};

/** **A goal's branch checked with the packages its own lockfile names** (proof run 22, 2026-09-30). The goal's checkout
 *  holds what it was made with: nothing in a new project, whose owner has installed nothing, and elsewhere a link to
 *  the owner's install, which lacks what the tasks added. Its test and typecheck failed on every proof run while the
 *  branch was green, and a goal of five merged PRs said "failed". So what it holds of an install git does not track is
 *  let go — a link is let go, never followed — and given again as a throwaway's is; what the branch tracks is its own.
 *  Tracked, not ignored, is the test: git calls a link "not ignored" where the pattern is `node_modules/`. */
export const reinstallIn = async (git: Git, repo: string, dir: string): Promise<void> => {
  for (const name of INSTALLED) {
    const tracked = await git(dir, ['ls-files', '--', name]);
    if (tracked.ok && tracked.value.trim() === '') await rm(join(dir, name), { recursive: true, force: true });
  }
  await provide(git, repo, dir);
};

/** A detached checkout of `ref`, with the repo's installed packages linked in; `drop` removes it. `git` is the
 *  caller's runner, handed in: the gate's is the one its merge ran on. `packages: false` for one nothing runs in —
 *  a rebase replay's (`merge-way.ts`), where an install would cost more than the replay. `of` is any checkout of the
 *  repo — a task's too: the cut is made from the main one, which holds the store every commit of theirs is in, and
 *  whose packages the jail can read. */
export const checkoutAt = async (git: Git, of: string, ref: string, o: { readonly packages?: boolean } = {}): Promise<Result<Throwaway, string>> => {
  const repo = mainCheckoutOf(of);
  // The folder it is cut in goes with it — only the checkout went, and a day of films and gates left 164 empty ones.
  const home = await mkdtemp(join(tmpdir(), 'briefy-checkout-'));
  const dir = join(home, 'app');
  // Cut with every hook off (`CLOSED`): `git worktree add` runs post-checkout, and where `core.hooksPath` is a folder
  // the repo tracks (Husky's `.husky`) the hook is the tree's own — the branch's — and would run as the owner, unjailed.
  const cut = await git(repo, [...CLOSED, 'worktree', 'add', '--detach', dir, ref]);
  if (!cut.ok) {
    await rm(home, { recursive: true, force: true });
    return cut;
  }
  if (o.packages !== false) await provide(git, repo, dir);
  return ok({
    dir,
    drop: async () => {
      await git(repo, ['worktree', 'remove', '--force', dir]);
      // The app a film or a gate ran here may still be writing its cache as it goes.
      await removeTree(home);
    },
  });
};
