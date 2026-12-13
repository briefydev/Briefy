// git run by the **daemon** inside a **worker's** checkout — a directory the worker owns and may rewrite (§1.51,
// R20 pass 7). The worktree add/branch/prune the daemon runs in the *repo* are not here: that directory is
// Briefy's, and gitIn (`worktree.ts`) stays their one owner. This is the other side of the fence — the verifier's
// `status`, the give-back's `checkout`, the branch advance's `update-ref` — every command the daemon points at a
// directory the worker has had time to write. It exists so "the daemon ran git in a directory the worker owns"
// can never become "the worker chose where that git ran, or what program it ran".
//
// Two escapes it closes, both proven by mutation in `daemon-git.test.ts`:
//
//  1. **The signpost.** A linked worktree's `.git` is a *file* naming the real git dir, and that git dir's
//     `commondir` is a file naming the shared store — both under paths the worker can write. Rewrite either and a
//     plain `git -C <checkout>` follows it: to the developer's main checkout, to a decoy repo, anywhere. The
//     commondir rewrite is the worse of the two, because the store it redirects to is one whose *config* the
//     worker fully controls — which turns escape (1) into escape (2). Closed by pinning `GIT_DIR` and
//     `GIT_COMMON_DIR` (and `GIT_WORK_TREE`) to the paths Briefy recorded the one moment they were honest — right
//     after its own `git worktree add`, before any worker ran — never by reading the worker's `.git` at command
//     time. The env wins over both files, so even a rewrite racing this call is simply ignored; the on-disk
//     pointer is still *read*, but only to refuse-and-report a checkout that no longer names Briefy's git dir.
//
//  2. **A program named by config or attributes.** `.gitattributes` is the worker's to write and can name a
//     `filter`/`diff`/`merge` driver; `core.hooksPath` can aim hooks at an in-tree `.husky/_` an ignored file
//     lets the worker fill; `hook.<id>.command` config hooks run on checkout and are **not** stopped by
//     `core.hooksPath` (measured on git 2.55). The closure is deliberately **not** "enumerate every program key" —
//     git keeps adding them and a driver's name is the attacker's to choose. It is: **the daemon's git reads no
//     config the worker can write.** After the pin, the only config in reach is the shared store's (guarded
//     read-only by the jail — the developer's, trusted) and per-worktree `config.worktree` (unread unless the
//     developer themselves turned on `extensions.worktreeConfig`, which lives in that guarded store). CLOSED is
//     the one exception that closure cannot cover on its own: two keys whose *value* is a trusted developer's but
//     whose *program* sits at an in-tree path the worker fills. Anything that remains open is named in the row.
import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { commonDirOf } from '../core/repo.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { real, realBeside } from './jail.js';
import { execOff } from './spawn-off.js';
import { pins, type Pin } from './git-pins.js';
export { pinnedGitdir, pinnedDirs } from './git-pins.js';


/** The two keys the pin alone cannot close: their value is the developer's committed config (a source the worker
 *  cannot write), but the program each names is a path *inside the tree* an ignored file lets the worker supply —
 *  a repo that keeps its hooks at `core.hooksPath=.husky/_`, an `fsmonitor` script beside the code. Forced here so
 *  the daemon runs neither, whatever the developer's own config says. Command-line `-c` wins over every config
 *  file including `config.worktree` (measured), so this holds even where worktree config is on. */
export const CLOSED: readonly string[] = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/** Record where a checkout's git *actually* lives, read from git at creation — before the worker exists, so the
 *  `.git` file it reads is still Briefy's own. Called by `createWorktree` the moment after `git worktree add`.
 *  `common` falls back to `gitdir` for a standalone (non-linked) checkout, which shares its store with no one. */
export const pinCheckout = (path: string, gitdir: string, common: string): void => {
  pins.set(resolve(path), { gitdir: resolve(gitdir), common: resolve(common) });
};

/** A checkout `git worktree move`d by Briefy (a finished task's, made a warm slot — `slots.ts slotFrom`): its git dir
 *  is the one it had, so its pin goes with it. A refused pin moves refused; a path with none moves nothing. */
export const movePin = (from: string, to: string): void => {
  const at = resolve(from);
  if (!pins.has(at)) return;
  pins.set(resolve(to), pins.get(at) ?? null);
  pins.delete(at);
};

export const SIGNPOST_MOVED = 'the checkout no longer names Briefy git dir';

/** Why a checkout a previous process made was pinned as refused. */
const UNVOUCHED = 'no git dir of its repo names this checkout back';

/** **A checkout a previous process made** — on the board after a restart, and the boot's to put back in reach
 *  (`restart.ts`). Its pin died with that process, and its `.git` has been a worker's to rewrite ever since, so
 *  it is vouched for from the **repo's** side: the common dir is read from the repo Briefy recorded, never from
 *  the checkout, and the gitdir is that common dir's own `worktrees/<name>` — the name the checkout gives is
 *  only a key — taken only where that gitdir names this checkout back. Anything else is pinned as refused, so
 *  every `daemonGit` there answers SIGNPOST_MOVED and its jail opens no git dir (`gitWritableOf`), rather than
 *  following a pointer nobody can vouch for. A checkout this process pinned itself keeps that pin. */
export const pinFromRepo = (path: string, repo: string): void => {
  const at = resolve(path);
  if (!pins.has(at)) pins.set(at, vouched(at, repo));
};

/** The pin the repo vouches for, or null. The checkout is resolved beside itself (`realBeside`): its own directory is
 *  the worker's to replace with a link, and a link there must not borrow another checkout's word. */
const vouched = (at: string, repo: string): Pin | null => {
  const store = repo === '' ? null : commonDirOf(repo);
  const named = namedBy(at);
  if (store?.ok !== true || named === null) return null;
  const common = real(store.value);
  const gitdir = join(common, 'worktrees', basename(named));
  const back = readText(join(gitdir, 'gitdir'));
  return back !== null && resolve(gitdir, back) === join(realBeside(at), '.git') ? { gitdir, common } : null;
};

/** The gitdir a checkout's `.git` file names, or null where it names none. */
const namedBy = (path: string): string | null => {
  const dotgit = readText(join(path, '.git'));
  return dotgit?.startsWith('gitdir: ') === true ? resolve(path, dotgit.slice('gitdir: '.length)) : null;
};

/** How the on-disk signpost differs from what Briefy recorded, or null if it still matches. Read here only to
 *  *report* — never to decide where git runs; the pin does that. A worker that rewrote `.git` or `commondir` is
 *  named, not followed. Best-effort: an unreadable file reads as moved, which is the safe direction. */
const signpostMoved = (path: string, pin: Pin): string | null => {
  const named = namedBy(path);
  if (named !== pin.gitdir) return `.git names ${named ?? '(no gitdir file)'}, not ${pin.gitdir}`;
  const cd = readText(join(pin.gitdir, 'commondir'));
  const common = cd === null ? pin.gitdir : resolve(pin.gitdir, cd);
  if (common !== pin.common) return `commondir names ${common}, not ${pin.common}`;
  return null;
};

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
};

/** The daemon's one door into a worker's checkout (R7). For a checkout Briefy created — the whole of the live
 *  flow: the verifier's read, `followHead` and `advanceBranch` mid-task, the same-process reclaim — the git dir is
 *  pinned to what was recorded at creation, a moved signpost is refused and reported, and the in-tree program keys
 *  are closed. For a path with no recorded pin — a standalone repo (a test's own), or a checkout left by a
 *  previous process and swept at boot — there is no trusted anchor to pin to, so this is deliberately **no
 *  stronger than the pre-§1.51 code**: the closed `-c` set and `-C` into the directory. A worker cannot reach that
 *  branch while it is alive (its checkout is pinned the moment it is made); the one residual it leaves — a
 *  leftover whose `.git` a since-dead worker rewrote, followed by the boot sweep after a restart — is named in the
 *  row, and is exactly what the code did before this change. */
export const daemonGit = async (path: string, args: readonly string[], io: Io = {}): Promise<Result<string, Error>> => {
  const at = resolve(path);
  const pin = pins.get(at);
  if (pin === null) return err(new Error(`${SIGNPOST_MOVED}: ${UNVOUCHED}`));
  if (pin === undefined) return runIn(['-C', at, ...CLOSED, ...args], {}, io);
  const moved = signpostMoved(at, pin);
  if (moved !== null) return err(new Error(`${SIGNPOST_MOVED}: ${moved}`));
  return runIn([...CLOSED, ...args], { cwd: at, env: { GIT_DIR: pin.gitdir, GIT_COMMON_DIR: pin.common, GIT_WORK_TREE: at } }, io);
};

/** How one call runs, for the readers that need more than a trimmed line: `raw` hands stdout back as git wrote it
 *  (a porcelain or `-z` reading, where a leading space is data, or a file's own bytes), `input` is written to git's
 *  stdin (a patch), `index` is an index file of the caller's own in place of the checkout's (the turn ledger's
 *  snapshots, `room-ledger.ts`: your staging is never touched), and the two bounds are the caller's own, as they
 *  were before it came through here. */
type Io = { readonly raw?: boolean; readonly input?: string; readonly index?: string; readonly maxBuffer?: number; readonly timeout?: number; /** Only stdout's NUL-separated records matching this pattern are answered (`spawn-wire.ts keep`). */ readonly keep?: string };

const runIn = async (args: readonly string[], where: { readonly cwd?: string; readonly env?: Record<string, string> }, io: Io): Promise<Result<string, Error>> => {
  const { input, raw, index, ...bounds } = io;
  // Started on the process thread (`spawn-off.ts`), never on the daemon's loop; it writes `input` and closes git's stdin.
  const r = await tryCatch(() => execOff('git', args, { ...bounds, ...(where.cwd === undefined ? {} : { cwd: where.cwd }), ...(input === undefined ? {} : { input }), env: { ...process.env, ...where.env, ...(index === undefined ? {} : { GIT_INDEX_FILE: index }) } }));
  if (!r.ok) return err(r.error);
  return ok(raw === true ? r.value.stdout : r.value.stdout.trim());
};

/** The default branch as GitHub has it: `origin/HEAD`, else `main`. One reading for the main watch and for the
 *  hollow pass's merged main (`hollow.ts` `mainMerged`), so the two never name different branches main. */
export const defaultBranch = async (path: string): Promise<string> => {
  const head = await daemonGit(path, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  return head.ok && head.value !== '' ? head.value.replace(/^origin\//u, '') : 'main';
};

/** A file's text as the repo held it at `ref`, read from git — never from the checkout, which is the worker's to write —
 *  or null where git has none. `cwd` is a task's checkout as often as the repo, so this is the pinned git (§1.51): a
 *  gate read through a `.git` the worker pointed elsewhere is a gate the worker wrote. */
export const treeAt = (cwd: string, ref: string): Promise<{ readonly read: (file: string) => Promise<string | null> }> =>
  Promise.resolve({
    read: async (file) => {
      const r = await daemonGit(cwd, ['show', `${ref}:${file}`], { raw: true });
      return r.ok ? r.value : null;
    },
  });
