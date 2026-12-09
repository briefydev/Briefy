// **Your Exports/ is never written by a merge** (`kept-saved.ts`). Git replaces an ignored file with the merge's without a
// word (git 2.55.0, git-merge(1): "Silently overwrite ignored files from the merge result. This is the default behavior"),
// so a branch that writes under an ignored Exports/ would take a finished file of yours with it — data loss blocks
// (decision 21). Asked before git is touched, and refused wherever git's answer cannot be read: the review of PR #513
// found `check-ignore` exiting 128 on a path beyond a link, read as "not ignored", and the person's Exports/y.mp4 replaced.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { BUFFER_BYTES, git } from '../core/git-output.js';
import { ok, tryCatch, type Result } from '../core/result.js';
import { execOff } from '../workers/spawn-off.js';

const EXPORTS = 'Exports';
/** How many paths of a branch are asked of git's ignore list in one call. */
const ASKED = 100;
/** git check-ignore's two answers: some path is ignored, none is. Anything else is no answer. */
const IGNORED = 0;
const NOT_IGNORED = 1;

/** The files git tracks in the project's Exports, in either letter case — on a disk that tells no case apart an
 *  `exports/` of yours is that folder — as paths from the project's top. */
export const trackedInExports = async (root: string): Promise<Result<readonly string[], string>> => {
  const listed = await git(root, ['ls-files', '-z', '--', `:(icase)${EXPORTS}`]);
  return listed.ok ? ok(listed.value.split('\0').filter((path) => path !== '')) : listed;
};

/** git's exit code: 0 where it succeeded, its own code where it failed, -1 where it said none. */
const exitOf = async (repo: string, args: readonly string[]): Promise<number> => {
  const ran = await tryCatch(() => execOff('git', ['-C', repo, ...args], { maxBuffer: BUFFER_BYTES }));
  if (ran.ok) return 0;
  const code: unknown = 'code' in ran.error ? ran.error.code : undefined;
  return typeof code === 'number' ? code : -1;
};

/** The paths something is at in the checkout now, a link among them. */
const there = async (repo: string, paths: readonly string[]): Promise<readonly string[]> => {
  const found = await Promise.all(paths.map(async (path) => ((await tryCatch(() => lstat(join(repo, path)))).ok ? [path] : [])));
  return found.flat();
};

/** git's answers about every path, a hundred at a time, until one is ignored: that one is enough to refuse. */
const askedOf = async (repo: string, paths: readonly string[]): Promise<readonly number[]> => {
  const answers: number[] = [];
  for (let at = 0; at < paths.length && !answers.includes(IGNORED); at += ASKED) answers.push(await exitOf(repo, ['check-ignore', '--', ...paths.slice(at, at + ASKED)]));
  return answers;
};

/** Null where the branch may land; else why not, said as a refusal: it writes an ignored path under Exports/, or git could
 *  not say what it writes or whether it ignores it. **Asked of a folder git tracks too** (the plan of 2026-11-30): there
 *  Briefy keeps each file it saved out of git by its own exact line (`kept-saved.ts`), and a branch that writes one of
 *  those names would replace it. There only a path something is at is asked — the file git would replace — so a repo
 *  that tracks its own Exports/ merges its new files as it always has. */
export const exportsWritten = async (repo: string, o: { readonly branch: string; readonly onto: string }): Promise<string | null> => {
  const written = await git(repo, ['diff', '--name-only', '--no-renames', '-z', `${o.onto}...${o.branch}`]);
  if (!written.ok) return `${o.branch} did not merge: git could not list what it writes, so Briefy could not tell whether it writes in your ${EXPORTS}/ folder; nothing landed`;
  const all = written.value.split('\0').filter((path) => /^exports(?:\/|$)/iu.test(path));
  const tracked = all.length === 0 ? ok([]) : await trackedInExports(repo);
  const under = tracked.ok && tracked.value.length > 0 ? await there(repo, all) : all;
  if (under.length === 0) return null;
  const answers = await askedOf(repo, under);
  if (answers.every((answer) => answer === NOT_IGNORED)) return null;
  const named = `${o.branch} writes ${under[0] ?? ''}${under.length > 1 ? ` and ${String(under.length - 1)} more` : ''} in ${EXPORTS}/`;
  return answers.includes(IGNORED) ? `${named}, where git would replace a file of yours without a word, so nothing landed — move it out of ${EXPORTS}/ on the branch` : `${named}, and git could not say whether it ignores that folder, so nothing landed — move it out of ${EXPORTS}/ on the branch`;
};
