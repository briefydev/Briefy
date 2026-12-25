// **Where a task's branch goes as its checkout's HEAD moves** (`head.ts`). Where HEAD went on, the branch goes with it, also
// after an amend or a rebase. Where HEAD left for another branch or commit that does not hold the task's work, the branch
// stays at the last commit HEAD stood on before, so that commit keeps its name. git's own log of HEAD says which it was.
import { daemonGit } from './daemon-git.js';
import type { Worktree } from './worktree.js';

type At = Pick<Worktree, 'path' | 'branch'>;
/** `to`: where the branch goes. `away`: where HEAD is while the branch stays, as a row says it; null where it goes along. */
export type Aim = { readonly to: string; /** The branch's tip as it was read; null where it was not. */ readonly tip: string | null } & ({ readonly away: null } | { readonly away: string; /** HEAD's place alone. */ readonly at: string });

/** The one action in git's log of HEAD that leaves the work: a checkout, which a switch and a bisect are logged as too. A
 *  commit, an amend, a rebase, a reset, a merge and an action not known here all go on with it, and the branch follows.
 *  Only the action is read, never the words after its colon. */
const LEAVES = 'checkout';
/** Of a commit's name, what a line shows. */
export const SHORT = 12;

type Move = { readonly to: string; readonly action: string };
/** HEAD's moves as its log has them, newest first; none where git keeps no log, null where it cannot be read. */
const movesOf = async (path: string): Promise<readonly Move[] | null> => {
  const log = await daemonGit(path, ['reflog', 'show', '--format=%H %gs', 'HEAD']);
  if (!log.ok) return null;
  return log.value === '' ? [] : log.value.split('\n').map((line) => {
    const end = line.indexOf(' ');
    return { to: line.slice(0, end), action: line.slice(end + 1).split(':', 1)[0] ?? '' };
  });
};
/** Those since it last stood at `tip`; null where its log does not hold that. With no log at all, HEAD is taken to have gone on. */
const movesSince = async (path: string, tip: string): Promise<readonly Move[] | null> => {
  const moves = await movesOf(path), at = moves?.findIndex(({ to }) => to === tip) ?? -1;
  return at < 0 && moves?.length !== 0 ? null : (moves ?? []).slice(0, Math.max(at, 0));
};
/** The commits HEAD stood on as it was checked out elsewhere. */
export const leftByCheckout = async (path: string): Promise<readonly string[]> => {
  const moves = (await movesOf(path)) ?? [];
  return moves.flatMap(({ action }, i) => { const from = moves[i + 1]; return action === LEAVES && from !== undefined ? [from.to] : []; });
};
/** The commit HEAD stood on when it was first checked out elsewhere, or null where it was not. */
const leftAt = (moves: readonly Move[], tip: string): string | null => {
  const first = moves.findLastIndex(({ action }) => action === LEAVES);
  return first < 0 ? null : (moves[first + 1]?.to ?? tip);
};

export const aimOf = async ({ path, branch }: At, head: string): Promise<Aim> => {
  const [tip, on] = await Promise.all([daemonGit(path, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]), daemonGit(path, ['symbolic-ref', '-q', '--short', 'HEAD'])]);
  const along: Aim = { to: head, tip: tip.ok ? tip.value : null, away: null };
  if (!tip.ok || tip.value === head) return along;
  const moves = await movesSince(path, tip.value), left = moves === null ? tip.value : leftAt(moves, tip.value);
  if (left === null || (await daemonGit(path, ['merge-base', '--is-ancestor', left, head])).ok) return along;
  const at = on.ok ? on.value : `commit ${head.slice(0, SHORT)}`;
  return { to: left, tip: tip.value, at, away: `on ${at}: this task’s branch ${branch} stays at its last commit, and \`git switch --detach ${branch}\` goes back to it` };
};
