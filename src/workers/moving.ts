// **What a cut left half done, in git's own keeping**: `refs/briefy/moving/<task|goal>/<id>/<landing|undo>/<branch>`, written before
// a landing moves its branch or an undo reverts, and removed once its rows are saved. A process that ends between the
// two leaves the ref, and the next start reads it (`harness/finish-moves.ts`). Its commit is never work a ref keeps:
// nothing that asks which refs hold a commit reads this namespace. A landing keeps beside it, under `moving-from/` and
// `moving-work/`, where its branch and its work stood as it began.
import { stepping, stepped, stepRefused } from '../core/short-steps.js';
import { err, ok, type Result } from '../core/result.js';
import { refusedSaid } from '../core/sentences.js';
import { revertsOn } from './branch-history.js';
import { daemonGit } from './daemon-git.js';
import { finishForward, landingSaid, NONE } from './forward-cut.js';
import { inARow, type Reverted } from './head.js';
import { standsUnfinished, unfinishedIn, unfinishedSaid, wayOutSaid } from './unfinished.js';

const NS = 'refs/briefy/moving/', FROM = 'refs/briefy/moving-from/', WORK = 'refs/briefy/moving-work/';
/** `on`: the branch it moves, kept in the ref's name, as a branch's name is always one a ref may have. */
export type Move = { readonly kind: 'task' | 'goal'; readonly id: string; readonly what: 'landing' | 'undo'; readonly on: string };
const pathOf = (m: Move): string => `${m.kind}/${m.id}/${m.what}/${m.on}`;
const tipAt = async (repo: string, ref: string): Promise<string> => { const at = await daemonGit(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]); return at.ok ? at.value.trim() : ''; };

/** The ref written at `sha`: a landing's commit, or the landing an undo takes back. A landing of the branch `work` keeps
 *  beside it where `on` and `work` stood then, so a fast-forward cut half done is finished only over the same two tips. */
const moving = async (repo: string, m: Move, sha: string, work?: string): Promise<Result<string, Error>> => {
  const [from, tip] = work === undefined ? ['', ''] : await Promise.all([tipAt(repo, `refs/heads/${m.on}`), tipAt(repo, `refs/heads/${work}`)]);
  const kept = from === '' || tip === '' ? [] : [`update ${FROM}${pathOf(m)} ${from}`, `update ${WORK}${pathOf(m)} ${tip}`];
  return daemonGit(repo, ['update-ref', '--stdin'], { input: [`update ${NS}${pathOf(m)} ${sha}`, ...kept, ''].join('\n') });
};
/** Each move begun with no ref, by repo and id: why, till its line reads it or it ends. */
const unkept = new Map<string, string>();
const keyOf = (repo: string, id: string): string => `${repo}\0${id}`;
/** Why a move was begun with no ref for the next start to know it by, '' where it has one: said once, on its line. */
export const unkeptSaid = (repo: string, id: string): string => {
  const why = unkept.get(keyOf(repo, id)) ?? '';
  unkept.delete(keyOf(repo, id));
  return why;
};
/** The move's refs taken away, all of them in one transaction. */
export const moved = async (repo: string, m: Move): Promise<void> => {
  await daemonGit(repo, ['update-ref', '--stdin'], { input: [NS, FROM, WORK].map((ns) => `delete ${ns}${pathOf(m)}\n`).join('') });
};
/** Where a landing's branch and its work stood when it began to move, or null where it kept none. */
const landingFrom = async (repo: string, m: Move): Promise<{ readonly from: string; readonly work: string } | null> => {
  const [from, work] = await Promise.all([tipAt(repo, `${FROM}${pathOf(m)}`), tipAt(repo, `${WORK}${pathOf(m)}`)]);
  return from === '' || work === '' ? null : { from, work };
};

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
const holds = async (repo: string, sha: string, branch: string): Promise<boolean> =>
  sha !== '' && branch !== '' && (await daemonGit(repo, ['merge-base', '--is-ancestor', sha, branch])).ok;

/** A move begun where nothing refuses it: the stop waits for it from here (`core/short-steps.ts`), and its ref says what it
 *  was. Why not, where its attachment is stopping. A ref that cannot be written refuses nothing: it is said (`unkeptSaid`). */
export const begun = async (repo: string, m: Move, sha: string, work?: string): Promise<string | null> => {
  const refused = stepRefused(repo);
  if (refused !== null) return refused;
  stepping(repo, m.id);
  const why = refusedSaid(await moving(repo, m, sha, work), (why) => `nothing records this ${m.what} for the next start, so a cut midway through it would not be finished or said then (${why})`);
  if (why !== '') unkept.set(keyOf(repo, m.id), why);
  return null;
};
/** A move over: its ref gone where its rows are saved, or where it never began, and the stop no longer waits for it. */
export const ended = async (repo: string, m: Move, o: { readonly saved: boolean }): Promise<void> => {
  if (o.saved) await moved(repo, m);
  stepped(repo, m.id); unkept.delete(keyOf(repo, m.id));
};
/** `work` as one move, begun and ended here; its ref `kept` where the next start has to finish it. Its line, done or
 *  refused, also says where no ref records it, as a landing's does. */
export const throughMove = async (repo: string, m: Move, sha: string, work: () => Promise<{ readonly out: Result<string, string>; readonly kept: boolean }>): Promise<Result<string, string>> => {
  const refused = await begun(repo, m, sha);
  if (refused !== null) return err(`${refused} — nothing was changed`);
  try {
    const { out, kept } = await work();
    if (!kept) await moved(repo, m);
    const why = unkeptSaid(repo, m.id), line = (text: string): string => (why === '' ? text : `${text} · ${why}`);
    return out.ok ? ok(line(out.value)) : err(line(out.error));
  } finally { stepped(repo, m.id); unkept.delete(keyOf(repo, m.id)); }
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

/** `merge` of the work `id`, after the landing of it a cut left is finished or said by `finish`, as the start does it:
 *  before anything reads the checkout, which may hold part of that landing. Answered alone only where that landing is
 *  kept for more, or finished and `merged`; else said before the merge, which goes on as any other. */
export const afterCut = async (repo: string, id: string, o: { readonly finish: () => Promise<readonly string[]>; readonly merged: () => boolean; readonly merge: () => Promise<Result<string, string>> }): Promise<Result<string, string>> => {
  const said = (await o.finish()).join(' · ');
  if (said === '') return o.merge();
  if ((await movesLeft(repo)).some((m) => m.id === id && m.what === 'landing')) return err(said);
  if (o.merged()) return ok(said);
  const merged = await o.merge();
  return merged.ok ? ok(`${said} · ${merged.value}`) : err(`${said} · ${merged.error}`);
};

/** A landing `m` a cut left, of the work `of` (`id`, on `branch`, its row's `state`, `waiting` with no worker on it): a fast-forward of it cut half done
 *  finished in your checkout first, from the tips its record kept, or said; then, where its commit is in its branch, its
 *  row saved by `save`; and the start's line for it. */
export const cutLanding = async (repo: string, m: Move & { readonly sha: string }, o: { readonly of: string; readonly id: string; readonly branch: string; readonly state: string; readonly waiting: boolean; readonly save: () => Promise<Result<boolean, Error>> }): Promise<ReturnType<typeof landingSaid>> => {
  const kept = o.state === 'merged' ? null : await landingFrom(repo, m);
  const cut = kept === null ? NONE : await finishForward(repo, { on: m.on, sha: m.sha, branch: o.branch, waiting: o.waiting, ...kept });
  const inIt = cut.kind !== 'left' && o.state !== 'merged' && (await holds(repo, m.sha, m.on));
  return landingSaid({ of: o.of, on: m.on, id: o.id }, cut, inIt ? await o.save() : ok(false));
};
