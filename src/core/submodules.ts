// What a landing says of the submodules it adds or moves. Briefy fetches none of them: where one comes from is written
// in the work itself, and git's own merge leaves them the same way.
import type { Result } from './result.js';
import { shellTyped } from './shell-word.js';

/** **What a chat in the sandbox is told of a submodule**: that its commands cannot add one, and the git tool can. The
 *  index names the commit first, so git checks out that one and no branch. */
export const REPOS_CLOSED = 'No command in Briefy’s sandbox adds a git repository below the project’s root, a submodule among them: the command is refused, or what it made is moved aside after it. Nor does one move or replace a submodule’s folder: switch branches and update submodules with your git tool. Add a submodule with your git tool: `submodule add <url> <path>`; to pin it, `update-index --cacheinfo 160000,<commit>,<path>`, then `submodule update <path>` (`git -C <path> rev-parse \'<tag>^{commit}\'` in a command reads a tag’s commit).';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

/** The mode git's tree gives a submodule: a commit of another repo, not a file. */
const GITLINK = '160000 ';
const NUL = '\0';

/** The submodules at `sha` among the paths that landed (`files`, as `git diff --name-only` writes them): new ones, and ones
 *  moved to another commit. Only declared ones are looked for, as git fills no other. */
export const submodulesIn = async (git: Git, repo: string, sha: string, files: readonly string[]): Promise<readonly string[]> => {
  const declared = await git(repo, ['config', '--blob', `${sha}:.gitmodules`, '-z', '--get-regexp', '^submodule\\..*\\.path$']);
  // Each entry is its key, a newline, its value.
  const paths = declared.ok ? declared.value.split(NUL).filter((entry) => entry.includes('\n')).map((entry) => entry.slice(entry.indexOf('\n') + 1)) : [];
  if (paths.length === 0) return [];
  // The same entries twice: as they are for the command, and as a diff writes them, to be found in `files`.
  const [plain, written] = await Promise.all([git(repo, ['ls-tree', '-z', sha, '--', ...paths]), git(repo, ['ls-tree', sha, '--', ...paths])]);
  if (!plain.ok || !written.ok) return [];
  const landed = new Set(files), as = written.value.split('\n');
  return plain.value.split(NUL).flatMap((entry, i) => (entry.startsWith(GITLINK) && landed.has(nameOf(as[i] ?? '')) ? [nameOf(entry)] : []));
};
const nameOf = (entry: string): string => entry.slice(entry.indexOf('\t') + 1);

/** Said on the merge line and in the news of it: every one by name, and the one command that fills them; '' where none. */
export const submodulesSaid = (paths: readonly string[] | undefined): string =>
  paths === undefined || paths.length === 0 ? '' : `submodules added or moved: ${paths.join(', ')} — not fetched here; \`git submodule update --init -- ${paths.map(shellTyped).join(' ')}\` fills them`;
/** …after what a line has already said. */
export const submodulesNote = (paths: readonly string[] | undefined): string => (submodulesSaid(paths) === '' ? '' : ` · ${submodulesSaid(paths)}`);
