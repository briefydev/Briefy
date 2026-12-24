// **What a push's card says beside its line** (developer drive, 2026-12-10: "run “git push -u origin main” in this
// checkout?" said neither where origin points nor how many commits go). Both are read through the git tool's own shut
// runner (`git-shut.ts`); a push to no named remote, or a fact that cannot be read, leaves the card its line as before.
import { plural } from '../core/words.js';
import { shutGit } from '../harness/git-shut.js';
import { isOption } from './git-options.js';

/** A remote's address with any user and password taken out of it: a card is no place for a token. */
const bare = (url: string): string => url.replace(/^([a-z][\w+.-]*:\/\/)[^/@]*@/iu, '$1');

/** Where a push to `remote` goes: its push address, else its address; '' where it is no remote of this repo. */
const urlOf = async (repo: string, remote: string): Promise<string> => {
  for (const key of [`remote.${remote}.pushurl`, `remote.${remote}.url`]) {
    const read = await shutGit(repo, ['config', '--get', key]);
    if (read.ok && read.value.trim() !== '') return bare(read.value.trim());
  }
  return '';
};

/** Flags after which the line pushes more, or other, than one branch's commits: no count is said for them. */
const NOT_ONE_BRANCH: readonly string[] = ['--all', '--mirror', '--tags', '--delete', '--prune'];

/** The commits `source` has that no ref of `remote` holds, as this repo last fetched it; null where it cannot be read. */
const newCommits = async (repo: string, remote: string, source: string): Promise<number | null> => {
  const read = await shutGit(repo, ['rev-list', '--count', source, '--not', `--remotes=${remote}`]);
  const n = read.ok ? Number.parseInt(read.value.trim(), 10) : Number.NaN;
  return Number.isNaN(n) ? null : n;
};

/** The facts a push's card adds after its question — `origin is <address> · 3 commits new to it, as of the last fetch`
 *  — from the words after `push`; '' where there are none to say. */
export const pushSaid = async (repo: string, rest: readonly string[]): Promise<string> => {
  const [remote, refspec = 'HEAD'] = rest.filter((a) => !a.startsWith('-'));
  const url = repo === '' || remote === undefined ? '' : await urlOf(repo, remote);
  if (remote === undefined || url === '') return '';
  const source = (refspec.split(':')[0] ?? '').replace(/^\+/u, '');
  const count = source === '' || rest.some((a) => a === '-d' || isOption(a, NOT_ONE_BRANCH)) ? null : await newCommits(repo, remote, source);
  return ` ${remote} is ${url}${count === null ? '' : ` · ${plural(count, 'commit')} new to it, as of the last fetch`}`;
};
