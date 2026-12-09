// A task's work **as it stands** (task row 112, 2026-10-09): the owner's #157, an agent room, built a list app of
// five new files, and its diff pane said `no changes yet · watching` — the pane read the branch, and a room commits
// nothing until its `/done` (`room-done.ts commitLeft`). Any CLI that does not commit as it goes left the pane blank.
// While the work is still being made, what is shown of it is the checkout itself — committed or not, new files too —
// as `/done` would commit it: never Briefy's own files, and Briefy's block kept out of a rules file the repo tracks.
// Built in a copy of the checkout's own index, so your staging, your HEAD and your branch are never touched, and the
// copy keeps git's look at every file, so only what changed is read again (~50 ms on 2,250 files).
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { daemonGit, pinnedGitdir } from '../workers/daemon-git.js';
import { keepRulesOut } from '../workers/rules-files.js';
import { ownPaths } from '../workers/worktree.js';

/** git's own words for a failure, as a line. */
const said = (r: Result<string, Error>): Result<string, string> => (r.ok ? ok(r.value) : err(r.error.message.split('\n').find((l) => l.trim() !== '') ?? r.error.message));
export const inCheckout = async (at: string, args: readonly string[], index?: string, input?: string): Promise<Result<string, string>> => said(await daemonGit(at, args, { ...(index === undefined ? {} : { index }), ...(input === undefined ? {} : { input }) }));

/** Where the checkout keeps its index: in the git dir Briefy pinned when it cut the checkout — asked of git only for a
 *  checkout it holds no pin for. */
export const indexOf = async (at: string): Promise<string | null> => {
  const gitdir = pinnedGitdir(at);
  if (gitdir !== undefined) return join(gitdir, 'index');
  const asked = await inCheckout(at, ['rev-parse', '--git-path', 'index']);
  return asked.ok ? resolve(at, asked.value) : null;
};

/** The checkout's files as one tree — everything `git add -A` takes but `own`, which goes back to HEAD — built in a
 *  throwaway copy of the checkout's index. A rules file git is told to leave alone (`keepRulesOut`) keeps the repo's
 *  text the index holds. */
export const treeNow = async (at: string, own: readonly string[]): Promise<Result<string, string>> => {
  const real = await indexOf(at);
  if (real === null) return err('its checkout has no index');
  const dir = await mkdtemp(join(tmpdir(), 'briefy-now-'));
  try {
    const index = join(dir, 'index');
    // No index yet (a checkout nothing was ever staged in) is an empty one: `add -A` then reads every file.
    if (existsSync(real)) {
      const copied = await tryCatch(() => copyFile(real, index));
      if (!copied.ok) return err(copied.error.message);
    }
    // Everything but what of Briefy's git would take in — a `node_modules` no `.gitignore` names was read whole at every
    // look — then Briefy's names back to HEAD, as `/done` does it. Only those: an `:!` naming an ignored file fails the
    // whole add (git 2.50), and an absent or ignored path is no error to `reset`.
    const takes = own.length === 0 ? null : await inCheckout(at, ['ls-files', '--others', '--exclude-standard', '--directory', '-z', '--', ...own], index);
    const skip = takes?.ok === true ? takes.value.split('\0').filter((p) => p !== '') : [];
    const added = await inCheckout(at, ['add', '-A', '--', '.', ...skip.map((p) => `:(exclude,literal)${p}`)], index);
    if (!added.ok) return added;
    // `--no-refresh` (git 2.36): the plain reset then looks at every file of the checkout to refresh an index that is
    // thrown away below — 10.7 s on 1,000,000 files, 1.27 s against 0.12 s on 300,000 (2026-11-13, this machine).
    // An older git refuses the flag, and is asked the old way.
    if (own.length > 0 && !(await inCheckout(at, ['reset', '-q', '--no-refresh', '--', ...own], index)).ok) await inCheckout(at, ['reset', '-q', '--', ...own], index);
    return await inCheckout(at, ['write-tree'], index);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** What `/done` would commit, as a tree: Briefy's own files left out, and the repo's text of a rules file it tracks
 *  taken in (the reading `uncommittedWork` makes). One at a time per checkout: a burst of asks reads it once each. */
export const workNow = (at: string): Promise<Result<string, string>> =>
  oneAtATime(`work-now:${resolve(at)}`, async () => {
    const tracked = await keepRulesOut(at);
    return treeNow(at, (await ownPaths(at)).filter((p) => !tracked.includes(p)));
  });

/** The states whose work is the branch: finished, and checked as it is there — `/done` committed what a room left. */
const ON_BRANCH: ReadonlySet<string> = new Set(['done', 'merged']);

/** The tree a task's work is shown as while it is still being made — a task's own checkout, there on disk — or null
 *  where its branch is the work: finished, given back, or a goal's, whose checkout is where its tasks are merged. */
export const liveTree = async (row: { readonly kind: string; readonly state: string; readonly worktree: string | null }): Promise<string | null> => {
  if (row.kind !== 'task' || ON_BRANCH.has(row.state) || row.worktree === null || row.worktree === '' || !existsSync(row.worktree)) return null;
  const tree = await workNow(row.worktree);
  return tree.ok && tree.value !== '' ? tree.value : null;
};
