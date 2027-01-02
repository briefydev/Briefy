// **A checkout's unfinished git operations**, read from the markers git itself leaves while one stands, each found through
// `rev-parse --git-path` so a linked worktree's are its own. It is only read: nothing here removes a lock, and Briefy ends
// an operation only where it read that the operation began with its own step.
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { err, tryCatch, type Result } from '../core/result.js';
import { daemonGit } from './daemon-git.js';
import { refusedSaid } from '../core/sentences.js';
import { log } from '../core/log.js';

type Op = 'merge' | 'revert' | 'cherry-pick' | 'rebase' | 'am' | 'sequence';
/** Every operation standing in a checkout and the lock on its index, by its absolute path; or that it could not be read,
 *  which is never taken for nothing standing. */
export type Unfinished = { readonly read: true; readonly ops: readonly Op[]; readonly lock: string | null } | { readonly read: false };

/** Each marker and what it means. A rebase's `rebase-apply` holds `applying` only for `git am`; a sequence of reverts or
 *  picks leaves its folder, beside the one commit it is stopped on, if any. */
const MARKERS: readonly (readonly [string, Op])[] = [
  ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'],
  ['REVERT_HEAD', 'revert'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['sequencer', 'sequence'],
];
const NAMES = [...MARKERS.map(([name]) => name), 'rebase-apply/applying', 'index.lock'];
const AM = NAMES.indexOf('rebase-apply/applying'), LOCK = NAMES.indexOf('index.lock');
const UNREAD: Unfinished = { read: false };

/** Whether a path stands: null where that could not be told, as a `stat` refused for another reason than its absence. */
const stands = async (path: string): Promise<boolean | null> => {
  const found = await tryCatch(() => stat(path));
  if (found.ok) return true;
  return 'code' in found.error && (found.error.code === 'ENOENT' || found.error.code === 'ENOTDIR') ? false : null;
};

/** What stands unfinished in the checkout at `at`, read now. */
export const unfinishedIn = async (at: string): Promise<Unfinished> => {
  const asked = await daemonGit(at, ['rev-parse', ...NAMES.flatMap((name) => ['--git-path', name])]);
  const paths = asked.ok ? asked.value.trim().split('\n').map((p) => resolve(at, p)) : [];
  const found = paths.length === NAMES.length ? await Promise.all(paths.map(stands)) : [null];
  if (found.includes(null)) return UNREAD;
  const am = found[AM] === true, ops = MARKERS.filter((_, i) => found[i] === true).map(([, op]) => (op === 'rebase' && am ? 'am' : op));
  return { read: true, ops: [...new Set(ops)], lock: found[LOCK] === true ? (paths[LOCK] ?? null) : null };
};

/** Whether anything stands unfinished, or could not be read. */
export const standsUnfinished = (u: Unfinished): boolean => !u.read || u.ops.length > 0 || u.lock !== null;

const WHAT: Readonly<Record<Op, string>> = {
  merge: 'a merge', revert: 'a revert', 'cherry-pick': 'a cherry-pick', rebase: 'a rebase', am: 'a patch series (`git am`)',
  sequence: 'a revert or cherry-pick of several commits',
};

/** The operations as said: a sequence's folder beside the revert or pick it is stopped on is that one, said once. */
const shown = (ops: readonly Op[]): readonly Op[] => (ops.includes('revert') || ops.includes('cherry-pick') ? ops.filter((op) => op !== 'sequence') : ops);

/** What stands, in words, and nothing of how to end it. */
export const unfinishedSaid = (u: Unfinished): string => {
  if (!u.read) return 'what stands unfinished could not be read';
  const said = shown(u.ops), ops = said.length === 0 ? [] : [`${said.map((op) => WHAT[op]).join(' and ')} ${said.length === 1 ? 'is' : 'are'} in progress`];
  return [...ops, ...(u.lock === null ? [] : [`${u.lock} is held`])].join(', and ');
};

/** The operations standing, without the lock: what a line read on every turn says, which any editor's refresh of the index
 *  would make flicker. '' where none stands or it could not be read. */
export const opsSaid = (u: Unfinished): string => (u.read ? unfinishedSaid({ ...u, lock: null }) : '');

/** git's own ways to end one operation, each with what it does. */
const endOf = (op: Op): string => op === 'sequence'
  ? 'its `git revert --continue` or `git cherry-pick --continue`, as it began, goes on with the rest and keeps the commits made, and its `--abort` takes them back'
  : `\`git ${op} --continue\` keeps what was resolved and goes on, and \`git ${op} --abort\` throws that away and puts back what stood before it began`;

/** git's own ways to end what stands, each with what it does: said only where the user asked for a step it stands in. */
export const wayOutSaid = (u: Unfinished): string => {
  if (!u.read) return '';
  const lock = u.lock === null ? [] : [`a git may still be running there; once none is, remove ${u.lock}`];
  return [...shown(u.ops).map(endOf), ...lock].join('; ');
};

/** What stands in `at`, then its ways out after a colon where it has any. */
const standingSaid = (at: string, u: Unfinished): string => { const way = wayOutSaid(u); return `${unfinishedSaid(u)} in ${at}${way === '' ? '' : `: ${way}`}`; };

/** `lead`, with what stands unfinished in `at` beside it and git's ways out, then `tail`: for a step the user asked for
 *  that does not go on. */
export const heldSaid = async (at: string, lead: string, tail: string): Promise<string> => {
  const u = await unfinishedIn(at);
  return standsUnfinished(u) ? `${lead}, and ${standingSaid(at, u)}${tail}` : `${lead}${tail}`;
};

/** Why a checkout with uncommitted changes takes no `to` that needs a clean one: an operation standing there is said with
 *  git's ways to end it, as neither a commit nor a stash takes its conflicts. */
export const notCleanSaid = async (at: string, to: string): Promise<string> => {
  const u = await unfinishedIn(at);
  return standsUnfinished(u) ? `your checkout has uncommitted changes, and ${standingSaid(at, u)}; ${to} needs a clean one` : `your checkout has uncommitted changes, and ${to} needs a clean one — commit them or set them aside first`;
};

/** **A step of Briefy's own in `at`**: run over any operation standing, as git itself decides what it lets through, but
 *  not under a held lock, which git refuses each such step under while a refused revert still leaves its sequence behind.
 *  Where it fails, its undo runs only where an operation it `ends` stands now and stood not before the step, read both
 *  times: that one is the step's own. One that stood before is someone else's, or an earlier cut's: said, not ended. */
export const ownStep = async <T>(at: string, o: { readonly step: () => Promise<Result<T, string>>; readonly undo: () => Promise<Result<unknown, string>>; readonly ends: readonly Op[] }): Promise<Result<T, string>> => {
  const before = await unfinishedIn(at);
  if (before.read && before.lock !== null) return err(`${before.lock} is held in ${at}, so nothing was started: ${wayOutSaid({ ...before, ops: [] })}`);
  const made = await o.step();
  if (made.ok) return made;
  const after = await unfinishedIn(at), endsIn = (u: Unfinished): boolean => u.read && u.ops.some((op) => o.ends.includes(op));
  if (after.read && !endsIn(after)) return made;
  if (!before.read || !after.read) return err(`${made.error} — what stands unfinished in ${at} could not be read, so nothing was aborted`);
  if (endsIn(before)) return err(`${made.error} — ${standingSaid(at, after)}; it stood before this step, so it was not aborted`);
  const back = await o.undo();
  if (back.ok) return err(`${made.error} — it was aborted, so nothing was changed`);
  return err(`${made.error} — its abort failed too (${back.error}), and ${standingSaid(at, await unfinishedIn(at))}`);
};

/** How many paths a list holds, and the command that lists them: a list that may run to thousands is never cut silently. */
export const countedPaths = (n: number, lists: string): string => `${String(n)} ${n === 1 ? 'path' : 'paths'} (\`${lists}\` lists them)`;

const RECORD = 'refs/briefy/merging/';

/** MERGE_HEAD's commit in `at`, or ''. */
const mergingAt = async (at: string): Promise<string> => { const head = await daemonGit(at, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']); return head.ok ? head.value.trim() : ''; };

/** `merge` run as Briefy's own into `into`: a record of the commit it merges written first, and taken away when it ends
 *  with that merge no longer standing. A cut, or an abort that failed, leaves the record beside the merge, which is how a
 *  merge left standing is known to be the one Briefy began. Where a merge already stands no record is written: that
 *  merge is someone's, and git refuses a second. */
export const recordedMerge = async <T>(at: string, o: { readonly branch: string; readonly into: string }, merge: () => Promise<T>): Promise<T> => {
  const [tip, standing] = await Promise.all([daemonGit(at, ['rev-parse', '--verify', '--quiet', `${o.branch}^{commit}`]), mergingAt(at)]);
  const recorded = tip.ok && standing === '' && (await daemonGit(at, ['update-ref', `${RECORD}${o.into}`, tip.value.trim()])).ok;
  try {
    return await merge();
  } finally {
    if (recorded && (await mergingAt(at)) !== tip.value.trim()) await forgotten(at, o.into);
  }
};

/** The record taken away. One git would not delete names a commit a later merge by hand could take, so it is logged. */
const forgotten = async (at: string, into: string): Promise<void> => {
  const gone = refusedSaid(await daemonGit(at, ['update-ref', '-d', `${RECORD}${into}`]), (why) => `${RECORD}${into} in ${at} stays, as git did not delete it (${why}): a merge of the commit it names there would be taken as Briefy's`);
  if (gone !== '') log(gone);
};

/** A merge left standing in `at` aborted, only where Briefy's record stands and names the commit it merges. */
export const abortRecorded = async (at: string, into: string): Promise<void> => {
  const [record, merging] = await Promise.all([daemonGit(at, ['rev-parse', '--verify', '--quiet', `${RECORD}${into}`]), mergingAt(at)]);
  if (!record.ok || record.value.trim() !== merging) return;
  if ((await daemonGit(at, ['merge', '--abort'])).ok) await forgotten(at, into);
};
