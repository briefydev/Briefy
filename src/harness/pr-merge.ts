// A merge is sent once its PR is open at the head Briefy pushed, and is believed only as GitHub reads back: an accepted or
// queued command is not a merged PR. The one mark kept is on the PR's own row, that a merge of this head was sent.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { PrRow, Store } from '../memory/store.js';
import type { Gh } from './gh.js';
import { publicationObservation, publicationTarget } from './pr-publication-remote.js';

type Deps = { readonly store: Store; readonly gh: Gh; readonly cwd: string };
/** A merge GitHub made: the commit it made, and the repo it is in. */
export type Merged = { readonly mergedSha: string; readonly target: string };
type Finish = (merged: Merged) => Promise<boolean>;
/** A merge that was not made, as the dispatch says it: in whose words, and whether anything was sent. */
export type MergeRefusal = { readonly said: string; readonly sent: boolean };
/** Why no merge stands: `refused`, GitHub's own no, with nothing left to look for; `closed`, its PR is no longer open. */
export type MergeStop = { readonly said: string; readonly refused?: true; readonly closed?: true };
const stop = (said: string): Result<never, MergeStop> => err({ said });
const unresolved = 'GitHub has not said yet whether it merged this; Briefy reads it again';
/** **GitHub's or gh's own no**, in the words each says it (measured on this store, 7–8 November: "is not mergeable: the
 *  merge commit cannot be cleanly created", "Base branch was modified. … (mergePullRequest)"). Anything else — a lost
 *  connection, a timeout, a server that gave up half way — may hide a merge that was taken, and only readback settles it. */
const REFUSED = /\(mergePullRequest\)$|\bis not mergeable\b|\bbase branch policy prohibits the merge\b/iu;
const MAYBE = /something went wrong|\btime[ds]?[ -]?out\b|\bHTTP 5\d\d\b/iu;
/** Without `owner/repo#512`: a name and a number that are no part of the answer. */
const unnamed = (said: string): string => said.split(/\s/u).filter((word) => !/#\d/u.test(word)).join(' ');
const definite = (said: string): boolean => REFUSED.test(said.trim()) && !MAYBE.test(unnamed(said));
const targetOf = (pr: PrRow) => {
  const target = publicationTarget(pr.url, pr.number);
  return target.ok ? ok({ target: target.value, head: pr.branch, base: pr.base, sha: pr.pushed }) : target;
};
/** `<head>:merge-sent:<ms>` on the row: a restart, a lost answer or a merge queue leaves it, and it is only read back for
 *  this long. Then the PR is read as any other, and GitHub answers a second send by what stands. */
const SENT = ':merge-sent:', SENT_MS = 600_000;
/** When this head's merge was sent and not settled; null for none. */
export const sentAt = (pr: PrRow): number | null => { const mark = pr.seen.find((m) => m.startsWith(`${pr.pushed}${SENT}`)); return mark === undefined ? null : Number(mark.slice(`${pr.pushed}${SENT}`.length)); };
/** The row's one merge mark: `mark`, or none. */
const marked = (d: Deps, pr: PrRow, mark: readonly string[]): Result<void, string> => {
  const now = d.store.prOf(pr.workId);
  if (!now.ok || now.value === null) return err(now.ok ? 'the PR is gone from Briefy’s records' : now.error.message);
  const kept = d.store.keepPr(pr.workId, { seen: [...now.value.seen.filter((m) => !m.includes(SENT)), ...mark] });
  return kept.ok ? ok(undefined) : err(kept.error.message);
};
/** Its mark comes off: nothing is left to look for, and why no merge stands. */
const settled = (d: Deps, pr: PrRow, why: MergeStop): Result<never, MergeStop> => {
  const off = marked(d, pr, []);
  return off.ok ? err(why) : stop(off.error);
};
const refusing = (no: MergeRefusal): MergeStop => no.sent ? { said: no.said, refused: true } : { said: no.said };
/** Where the PR lives, and what GitHub says of it now. */
const readNow = async (d: Deps, pr: PrRow) => {
  const target = targetOf(pr);
  return target.ok ? ok({ target: target.value.target, remote: await publicationObservation(d.gh, d.cwd, target.value, pr.number) }) : stop(target.error);
};
/** What a sent merge came to. `no`: the dispatch's own definite no, which needs no reading to be one. */
const observeMerge = async (d: Deps, pr: PrRow, finish: Finish, no?: MergeRefusal): Promise<Result<void, MergeStop>> => {
  const now = await readNow(d, pr);
  if (!now.ok) return now;
  const { target, remote } = now.value;
  if (remote.ok && remote.value.state === 'closed') return settled(d, pr, { said: 'the PR was closed without merging', closed: true });
  if (remote.ok && remote.value.state === 'merged' && remote.value.mergedSha !== null) {
    return await finish({ mergedSha: remote.value.mergedSha, target }) ? ok(undefined) : stop('GitHub merged it, but Briefy could not record that; it is read again');
  }
  if (no === undefined) return stop(remote.ok ? unresolved : remote.error);
  return settled(d, pr, refusing(no));
};
/** A merge sent before and not settled: null where there is none, its PR was closed, or it was sent too long ago to wait on. */
export const reconcileMerge = async (d: Deps, pr: PrRow, finish: Finish): Promise<Result<void, MergeStop> | null> => {
  const at = sentAt(pr);
  if (at === null) return null;
  const seen = await observeMerge(d, pr, finish);
  return !seen.ok && (seen.error.closed === true || Date.now() - at >= SENT_MS) ? null : seen;
};
/** A success, and any error but a definite no, may conceal an accepted merge/queue operation. Only readback settles it. */
const refusalOf = (sent: Result<Result<string, MergeRefusal>, Error>): MergeRefusal | undefined =>
  sent.ok && !sent.value.ok && (!sent.value.error.sent || definite(sent.value.error.said)) ? sent.value.error : undefined;
type MergeEffect = { readonly dispatch: (target: string) => Promise<Result<string, MergeRefusal>>; readonly finish: Finish; readonly permission: () => Result<void, string> };
export const dispatchMerge = async (d: Deps, pr: PrRow, { dispatch, finish, permission }: MergeEffect): Promise<Result<void, MergeStop>> => {
  const before = await readNow(d, pr);
  if (!before.ok) return before;
  const { target, remote } = before.value;
  if (!remote.ok) return stop(remote.error);
  if (remote.value.state !== 'open') return stop(`PR #${String(pr.number)} is ${remote.value.state} on GitHub; no merge was sent`);
  const allowed = permission();
  if (!allowed.ok) return stop(allowed.error);
  const kept = marked(d, pr, [`${pr.pushed}${SENT}${String(Date.now())}`]);
  if (!kept.ok) return stop(`no merge was sent — ${kept.error}`);
  return observeMerge(d, pr, finish, refusalOf(await tryCatch(() => dispatch(target))));
};

/** What its owner made of a recorded PR on GitHub, whatever head they left it at; null where that cannot be read of this PR. */
export const ownersPr = async (d: Pick<Deps, 'gh' | 'cwd'>, pr: PrRow): Promise<{ readonly state: 'open' | 'closed' | 'merged'; readonly headSha: string; readonly mergedSha: string | null } | null> => {
  const target = publicationTarget(pr.url, pr.number);
  if (!target.ok) return null;
  const remote = await publicationObservation(d.gh, d.cwd, { target: target.value, head: pr.branch, base: pr.base }, pr.number);
  return remote.ok ? remote.value : null;
};

/** A merge made outside Briefy: the work is marked merged only where GitHub merged the very head Briefy pushed. */
export const observeExternalMerge = async (d: Deps, previous: PrRow, say: (line: string) => void, finish: (pr: PrRow, at: { readonly work: boolean; readonly mergedSha: string | null }) => Promise<boolean>): Promise<void> => {
  const current = d.store.prOf(previous.workId);
  if (!current.ok || current.value === null) return;
  const pr = current.value, remote = await ownersPr(d, pr);
  if (remote?.state !== 'merged') { say('GitHub merge identity/outcome is unconfirmed; no work was marked merged'); return; }
  const now = d.store.prOf(pr.workId);
  if (!now.ok || JSON.stringify(now.value) !== JSON.stringify(pr)) return;
  await finish(pr, { work: remote.headSha === pr.pushed, mergedSha: remote.mergedSha });
};
