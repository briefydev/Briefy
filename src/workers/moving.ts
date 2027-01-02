// **What a cut left half done, in git's own keeping**: `refs/briefy/moving/<task|goal>/<id>/<landing|undo>/<branch>`, written before
// a landing moves its branch or an undo reverts, and removed once its rows are saved. A process that ends between the
// two leaves the ref, and the next start reads it (`harness/finish-moves.ts`). Its commit is never work a ref keeps:
// nothing that asks which refs hold a commit reads this namespace.
import { stepping, stepped, stepRefused } from '../core/short-steps.js';
import { err, type Result } from '../core/result.js';
import { revertsOn } from './branch-history.js';
import { daemonGit } from './daemon-git.js';
import { inARow, type Reverted } from './head.js';
import { standsUnfinished, unfinishedIn, unfinishedSaid, wayOutSaid } from './unfinished.js';

const NS = 'refs/briefy/moving/';
/** `on`: the branch it moves, kept in the ref's name, as a branch's name is always one a ref may have. */
export type Move = { readonly kind: 'task' | 'goal'; readonly id: string; readonly what: 'landing' | 'undo'; readonly on: string };
const refOf = (m: Move): string => `${NS}${m.kind}/${m.id}/${m.what}/${m.on}`;

/** The ref written at `sha`: a landing's commit, or the landing an undo takes back; and taken away. */
const moving = async (repo: string, m: Move, sha: string): Promise<void> => { await daemonGit(repo, ['update-ref', refOf(m), sha]); };
export const moved = async (repo: string, m: Move): Promise<void> => { await daemonGit(repo, ['update-ref', '-d', refOf(m)]); };

/** Every move a cut left, with its commit: one read, nothing where there is none. */
export const movesLeft = async (repo: string): Promise<readonly (Move & { readonly sha: string })[]> => {
  const listed = await daemonGit(repo, ['for-each-ref', '--format=%(refname) %(objectname)', NS]);
  return (listed.ok ? listed.value.split('\n') : []).flatMap((line) => {
    const [ref = '', sha = ''] = line.split(' '), [kind, id, what, ...on] = ref.slice(NS.length).split('/');
    return (kind === 'task' || kind === 'goal') && id !== undefined && (what === 'landing' || what === 'undo') && on.length > 0 ? [{ kind, id, what, on: on.join('/'), sha }] : [];
  });
};

/** The branch the checkout stands on, '' where it is detached. */
export const standingOn = async (repo: string): Promise<string> => { const on = await daemonGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']); return on.ok ? on.value.trim() : ''; };

/** Whether `sha` is in `branch`'s history. */
export const holds = async (repo: string, sha: string, branch: string): Promise<boolean> =>
  sha !== '' && branch !== '' && (await daemonGit(repo, ['merge-base', '--is-ancestor', sha, branch])).ok;

/** A move begun where nothing refuses it: the stop waits for it from here (`core/short-steps.ts`), and its ref says what it
 *  was. Why not, where its attachment is stopping. A ref that cannot be written refuses nothing. */
export const begun = async (repo: string, m: Move, sha: string): Promise<string | null> => {
  const refused = stepRefused(repo);
  if (refused !== null) return refused;
  stepping(repo, m.id);
  await moving(repo, m, sha);
  return null;
};
/** A move over: its ref gone where its rows are saved, or where it never began, and the stop no longer waits for it. */
export const ended = async (repo: string, m: Move, o: { readonly saved: boolean }): Promise<void> => {
  if (o.saved) await moved(repo, m);
  stepped(repo, m.id);
};
/** `work` as one move, begun and ended here; its ref `kept` where the next start has to finish it. */
export const throughMove = async <T>(repo: string, m: Move, sha: string, work: () => Promise<{ readonly out: Result<T, string>; readonly kept: boolean }>): Promise<Result<T, string>> => {
  const refused = await begun(repo, m, sha);
  if (refused !== null) return err(`${refused} — nothing was changed`);
  try {
    const { out, kept } = await work();
    if (!kept) await moved(repo, m);
    return out;
  } finally { stepped(repo, m.id); }
};

/** Git's reverts of `commits` on `m.on` since the move's commit that still stand (a revert a later one took back does not),
 *  newest first, and the undo they make where they cover every commit one after another. */
export const standing = async (repo: string, commits: readonly string[], m: Move & { readonly sha: string }): Promise<{ readonly stands: ReadonlyMap<string, string>; readonly undo: Reverted | null }> => {
  const named = await revertsOn(repo, m.sha, m.on);
  const stands = new Map([...named].filter(([of, by]) => commits.includes(of) && !named.has(by))), all = [...stands.values()];
  return { stands, undo: stands.size === commits.length ? await inARow(repo, all[0] ?? '', all) : null };
};

/** Whether the checkout at `repo` reads clean; not where it cannot be read. */
const cleanAt = async (repo: string): Promise<boolean> => { const status = await daemonGit(repo, ['status', '--porcelain']); return status.ok && status.value.trim() === ''; };

/** What an undo a stop cut leaves the user in the checkout at `repo`, `of` the work, said with how to go on; null where it
 *  is all there. A revert left standing is said with git's ways to end it, and kept for the next start to read again;
 *  "nothing was changed" only where the checkout reads clean, as the undo began on a clean one. */
export const cutSaid = async (repo: string, of: string, m: Move, o: { readonly commits: readonly string[]; readonly stands: ReadonlyMap<string, string>; readonly undo: Reverted | null }): Promise<{ readonly line: string; readonly kept?: true } | null> => {
  const cut = `the undo of ${of} was cut by the last stop`, still = `nothing else was changed, and ${of} is still merged`, now = await unfinishedIn(repo);
  const rest = o.commits.filter((c) => !o.stands.has(c)), made = o.stands.size === 0 ? '' : ` with ${String(o.stands.size)} of ${String(o.commits.length)} revert commits on ${m.on}`;
  const way = wayOutSaid(now);
  if (standsUnfinished(now)) return { line: `${cut}${made}, and in your checkout ${unfinishedSaid(now)}${way === '' ? '' : `: ${way}`}; ${of} is still merged, and the next start reads this again`, kept: true };
  if (o.stands.size === 0) return { line: (await cleanAt(repo)) ? `no revert of ${of}'s merge stands on ${m.on}; nothing was changed, and ${of} is still merged` : `${cut} before any revert commit stood, and your checkout has uncommitted changes, which may be what it wrote — \`git status\` shows them; ${of} is still merged` };
  if (rest.length > 0) return { line: `${cut} with ${String(o.stands.size)} of ${String(o.commits.length)} revert commits on ${m.on}; ${still}. \`git revert --no-edit ${rest.join(' ')}\` reverts the rest, and the next start saves the undo`, kept: true };
  return o.undo?.unknown === '' ? null : { line: `${cut}, and its revert commits are on ${m.on} with another commit between them, so they are not taken as its undo; ${still}` };
};
