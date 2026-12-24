// **The checkout as it is now** (S6/S62, S16). The chat said "main stays at 62e74508 … origin doesn't have it yet" while
// main and origin were both at 1072f8d3: nothing in its state said where the checkout stood, so it said what an earlier
// git line in its thread had shown. And a git step that failed half way left a merge in progress while the chat's last
// words were "main is unchanged": the tool handed back git's own words and nothing of what they left. One read, here,
// for both: the branch, its commit, how it stands to its upstream as last fetched, the paths not committed, and a
// merge in progress. Through the daemon's own door (`daemonGit`), so no program the checkout's config names runs.
import { ok, type Result } from '../core/result.js';
import { plural } from '../core/words.js';
import { daemonGit } from '../workers/daemon-git.js';
import { plantedConfig, SHUT_PAST_CLOSED, UNREAD_STORE } from './git-shut.js';
import { programsOf } from './git-programs.js';

const SHORT = 8;

type CheckoutNow = {
  readonly branch: string;
  readonly head: string;
  readonly upstream: string;
  /** Whether git wrote `# branch.ab`: it writes none where the upstream is set but its ref is missing. */
  readonly upstreamFound: boolean;
  readonly ahead: number;
  readonly behind: number;
  readonly changed: number;
  readonly conflicted: number;
  /** MERGE_HEAD's commit, or '' where no merge is in progress. */
  readonly merging: string;
};

/** One `# branch.<key>` header of `status --porcelain=v2 --branch`, or '' where git wrote none. */
const header = (lines: readonly string[], key: string): string => {
  const lead = `# branch.${key} `;
  return lines.find((l) => l.startsWith(lead))?.slice(lead.length) ?? '';
};

const parsed = (status: string, merging: string): CheckoutNow => {
  const lines = status.split('\n');
  const ab = /^\+(\d+) -(\d+)$/u.exec(header(lines, 'ab'));
  const [ahead = 0, behind = 0] = (ab ?? []).slice(1).map(Number);
  return {
    branch: header(lines, 'head'),
    head: header(lines, 'oid'),
    upstream: header(lines, 'upstream'),
    upstreamFound: ab !== null,
    ahead,
    behind,
    changed: lines.filter((l) => /^[12?] /u.test(l)).length,
    conflicted: lines.filter((l) => l.startsWith('u ')).length,
    merging,
  };
};

const whereSaid = (c: CheckoutNow): string => {
  if (c.head === '(initial)') return `${c.branch}, no commit yet`;
  return c.branch === '(detached)' ? `detached HEAD at ${c.head.slice(0, SHORT)}` : `${c.branch} at ${c.head.slice(0, SHORT)}`;
};

/** The names of this repo's remotes: what a push or a pull request can go to at all. */
export const remotesRead = async (repo: string): Promise<Result<readonly string[], Error>> =>
  daemonGit(repo, ['remote']).then((read) => (read.ok ? ok(read.value.split('\n').filter((name) => name !== '')) : read));
/** …none where git would not say. */
export const remotesOf = async (repo: string): Promise<readonly string[]> => remotesRead(repo).then((read) => (read.ok ? read.value : []));

/** The upstream is said as last fetched: this read asks no remote, so it says what the checkout knows of it. */
const upstreamSaid = (c: CheckoutNow, remotes: readonly string[]): string => {
  if (c.upstream === '') return remotes.length === 0 ? 'no remote, so no push or pull request' : 'no upstream';
  if (!c.upstreamFound) return `upstream ${c.upstream} not found`;
  return c.ahead === 0 && c.behind === 0 ? `level with ${c.upstream} as last fetched` : `${String(c.ahead)} ahead and ${String(c.behind)} behind ${c.upstream} as last fetched`;
};

const treeSaid = (c: CheckoutNow): string => {
  if (c.merging !== '') return `a merge is in progress (MERGE_HEAD ${c.merging.slice(0, SHORT)}), ${plural(c.conflicted, 'path')} in conflict, not committed — \`git merge --abort\` undoes it`;
  if (c.conflicted > 0) return `${plural(c.conflicted, 'path')} in conflict`;
  return c.changed === 0 ? 'clean' : `${plural(c.changed, 'path')} changed, not committed`;
};

/** What the line says where the repo's config reads a file a shell line writes (`git-shut.ts plantedConfig`). */
export const UNSAFE_CHECKOUT = 'could not be read safely';

/** The checkout in one line, read when it is called — or '' where there is no repo, or git would not say. **Read with
 *  the git tool's own settings** (`git-shut.ts`): this runs every turn and after every git write, as the person,
 *  outside the jail, in a work tree a shell line writes. A config that reads such a file is not read past at all — the
 *  line says so, and the turn goes on — and a submodule's work tree is not looked into (`git status` ran git inside it,
 *  with the config a line can put there); a submodule moved to another commit still counts. */
export const checkoutLine = async (repo: string): Promise<string> => {
  if (repo === '') return '';
  const planted = await plantedConfig(repo);
  if (planted?.startsWith(UNREAD_STORE) === true) return '';
  if (planted !== null) return `${UNSAFE_CHECKOUT}: ${planted}`;
  // A driver the config names that a line could change is shut for this read too (`git-programs.ts`).
  const { overrides } = await programsOf(repo);
  const [status, merge] = await Promise.all([daemonGit(repo, [...SHUT_PAST_CLOSED, ...overrides, '--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--ignore-submodules=dirty'], { raw: true }), daemonGit(repo, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])]);
  if (!status.ok) return '';
  const c = parsed(status.value, merge.ok ? merge.value.trim() : '');
  return `${whereSaid(c)} · ${upstreamSaid(c, c.upstream === '' ? await remotesOf(repo) : [])} · ${treeSaid(c)}`;
};
