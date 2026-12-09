// The checkout a chat shell line runs in, as its jail draws it (moved whole from `shell.ts`): the repo's root, the
// ignored build folders a look may write, and the git store that stays closed.
import { lstat, mkdir, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { repoRoot } from '../core/repo.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { notLink, real } from '../workers/jail-paths.js';
import { gitIn } from '../workers/worktree.js';
// The look's own reads run as the person, in the work tree its lines write: with the git tool's settings (`git-shut.ts`).
import { SHUT } from './git-shut.js';

const BUILD_FOLDERS = ['dist', 'dist-firefox', 'dist-safari', 'safari-app', 'build', 'out', 'coverage', 'target', '.next', 'node_modules/.cache', 'node_modules/.vite'] as const;

const buildFolder = async (repo: string, name: string, files: readonly string[]): Promise<Result<string | null, string>> => {
  if (files.some((p) => p === name || p.startsWith(`${name}/`))) return ok(null);
  const at = join(repo, name);
  // A cache inside the packages is opened only where the packages are (the first-run walk, 2026-11-28): made in a repo
  // that had installed none, it left a `node_modules` holding no package, and every checkout cut after took that for
  // the repo's install — linked it, and told its worker the packages were there (`workers/deps.ts`).
  if (name.includes('/') && !(await tryCatch(() => stat(dirname(at)))).ok) return ok(null);
  const ignored = await gitIn(repo, ['check-ignore', '-q', '--', `${name}/`], { closed: SHUT });
  if (!ignored.ok || !notLink(at) || !notLink(dirname(at))) return ok(null);
  const made = await tryCatch(() => mkdir(at, { recursive: true }));
  if (!made.ok) return err(made.error.message);
  return ok(real(at) === join(real(repo), name) ? at : null);
};

/** Only ignored output folders with no tracked content are opened, never a symlink or tracked build source. */
const buildFolders = async (repo: string): Promise<Result<readonly string[], string>> => {
  const tracked = await gitIn(repo, ['ls-files', '-z'], { closed: SHUT });
  if (!tracked.ok) return err(tracked.error.message);
  const files = tracked.value.split('\0');
  const folders: string[] = [];
  for (const name of BUILD_FOLDERS) {
    const folder = await buildFolder(repo, name, files);
    if (!folder.ok) return folder;
    if (folder.value !== null) folders.push(folder.value);
  }
  return ok(folders);
};

type Checkout = { readonly repo: string; readonly builds: readonly string[]; readonly guarded: readonly string[] };

export const shellCheckout = async (cwd: string): Promise<Result<Checkout, string>> => {
  const root = await repoRoot(cwd);
  if (!root.ok) return root;
  if (root.value === '') return ok({ repo: cwd, builds: [], guarded: [] });
  const repo = root.value;
  const builds = await buildFolders(repo);
  if (!builds.ok) return builds;
  const guarded: string[] = [];
  // The repos around this one too (the review of #594): a session in a subfolder, where a line made a `.git` of its own,
  // is read as that new repo here — and the store of the repo the session started in must stay closed all the same.
  for (const top of [repo, ...(await enclosing(repo))]) {
    const stores = await storesOf(top);
    if (!stores.ok) return stores;
    guarded.push(...stores.value);
  }
  return ok({ repo, builds: builds.value, guarded: [...new Set(guarded)] });
};

/** A repo's git folder and shared store, and its `.git` — a linked worktree's is a file naming its git folder: rewritten,
 *  the next git outside the jail reads another's config (the review of #590). Guarded whatever it is. */
const storesOf = async (top: string): Promise<Result<readonly string[], string>> => {
  const stores = [join(top, '.git')];
  for (const flag of ['--absolute-git-dir', '--git-common-dir']) {
    const dir = await gitIn(top, ['rev-parse', flag], { closed: SHUT });
    if (!dir.ok) return err(dir.error.message);
    stores.push(resolve(top, dir.value.trim()));
  }
  return ok(stores);
};
/** The folders above `repo` that hold a `.git`: the repos it sits in. */
const enclosing = async (repo: string): Promise<readonly string[]> => {
  const found: string[] = [];
  // Off the daemon's loop: a stat apiece, never a synchronous one (`daemon-loop.test.ts`).
  for (let at = dirname(repo); at !== dirname(at); at = dirname(at)) if ((await tryCatch(() => lstat(join(at, '.git')))).ok) found.push(at);
  return found;
};
