// **What a branch changes about the hooks your checkout runs** (the owner, 2026-09-25).
//
// Briefy's own merge lands in the developer's checkout and commits there — the squash's commit runs pre-commit,
// `--no-ff` pre-merge-commit, and the push after it pre-push — and git runs those hooks from the tree it is in.
// Where the hooks are tracked (Husky's `.husky`, a `.githooks` the config points at), that is the branch's copy, run
// as the developer, outside any jail (measured). So a merge whose change reaches them waits for a card on every dial
// (`merge-card.ts clearHooks`), and every other merge runs the developer's own hooks as it always has.
//
// "Reaches them" is read three ways: a path under a hooks folder — the two usual ones and the one this checkout's
// `core.hooksPath` names; a file that tells a hook manager what to run; and the package.json fields that install or
// declare hooks. What a developer's own hook then runs — `npm test`, lint-staged's config — is the merged code like
// any other file, and running it is the one thing the owner kept.
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { attempt, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

const HOOK_DIRS: readonly string[] = ['.husky', '.githooks'];

/** The files a hook manager reads its hooks from: lefthook (and its script folder), pre-commit, Husky 4, and
 *  simple-git-hooks. At the root only, where each of them looks. */
const MANAGERS = /^(?:\.config\/)?\.?lefthook(?:-local)?\.(?:ya?ml|jsonc?|toml)$|^\.lefthook(?:-local)?\/|^\.pre-commit-config\.ya?ml$|^\.huskyrc(?:\.[a-z]+)?$|^husky\.config\.[cm]?js$|^\.?simple-git-hooks\.(?:json|[cm]?js)$/u;

/** The package.json fields that install hooks (`prepare`, where Husky sets `core.hooksPath`) or name what they run
 *  (Husky 4, simple-git-hooks, pre-commit, yorkie). */
const FIELDS: readonly (readonly string[])[] = [['scripts', 'prepare'], ['husky'], ['simple-git-hooks'], ['pre-commit'], ['gitHooks']];

/** Git reads a leading `~/` in `core.hooksPath` as the home folder. */
const HOME = '~/';

const under = (path: string, dir: string): boolean => dir === '' || path === dir || path.startsWith(`${dir}/`);

/** The folder this checkout's `core.hooksPath` names, as a path inside the repo — '' for the root itself, null
 *  where it is unset or outside the tree (a folder no branch can write). Relative is from the top of the tree. */
const configuredDir = async (git: Git, repo: string): Promise<string | null> => {
  const set = await git(repo, ['config', '--get', 'core.hooksPath']);
  const said = set.ok ? set.value.trim() : '';
  if (said === '') return null;
  const top = await git(repo, ['rev-parse', '--show-toplevel']);
  const root = top.ok ? top.value.trim() : repo;
  const inside = relative(root, resolve(root, said.startsWith(HOME) ? join(homedir(), said.slice(HOME.length)) : said));
  return inside.startsWith('..') || isAbsolute(inside) ? null : inside;
};

const dig = (value: unknown, path: readonly string[]): unknown => path.reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), value);

/** package.json as `ref` holds it: `{}` where there is none, null where it does not read. */
const pkgAt = async (git: Git, repo: string, ref: string): Promise<unknown> => {
  const shown = await git(repo, ['show', `${ref}:package.json`]);
  if (!shown.ok) return {};
  const parsed = attempt((): unknown => JSON.parse(shown.value));
  return parsed.ok ? parsed.value : null;
};

/** The hook fields the branch changed. One that does not read cannot be told apart, so it is named whole. */
const fieldsMoved = async (git: Git, repo: string, from: string, to: string): Promise<readonly string[]> => {
  const [was, now] = await Promise.all([pkgAt(git, repo, from), pkgAt(git, repo, to)]);
  if (was === null || now === null) return ['package.json (it does not read, so its hook fields cannot be told apart)'];
  return FIELDS.filter((f) => JSON.stringify(dig(was, f)) !== JSON.stringify(dig(now, f))).map((f) => `package.json's ${f.join('.')}`);
};

/** Every path of the branch's change — since it forked from your branch — that reaches the hooks your checkout
 *  runs. Renames count on both sides. A change git cannot list is named as one, so the merge asks rather than
 *  landing unread. */
export const hookPathsIn = async (git: Git, repo: string, branch: string): Promise<readonly string[]> => {
  const fork = await git(repo, ['merge-base', 'HEAD', branch]);
  const from = fork.ok ? fork.value.trim() : '';
  const listed = fork.ok ? await git(repo, ['diff', '--name-only', '--no-renames', '-z', from, branch]) : fork;
  if (!listed.ok) return [`the branch's change (git could not list it: ${listed.error})`];
  const paths = listed.value.split('\0').filter((p) => p !== '');
  const configured = await configuredDir(git, repo);
  const dirs = configured === null ? HOOK_DIRS : [...HOOK_DIRS, configured];
  const touched = paths.filter((p) => dirs.some((d) => under(p, d)) || MANAGERS.test(p));
  return paths.includes('package.json') ? [...touched, ...(await fieldsMoved(git, repo, from, branch))] : touched;
};
