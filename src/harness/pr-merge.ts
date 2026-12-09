// Merge dispatch uses the protected publication intent. An accepted/queued command is not a merged PR.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { PrRow } from '../memory/store.js';
import type { EventBus } from '../core/events.js';
import type { Store } from '../memory/store.js';
import { repoKey } from '../core/same-path.js';
import type { Gh } from './gh.js';
import { checkPublication, planPublication, publicationWorkCurrent, readPublication, restorePublication, savePublication, type PublicationIntent } from './pr-publication.js';
import { publicationObservation, publicationTarget } from './pr-publication-remote.js';

type Deps = { readonly store: Store; readonly bus: Pick<EventBus, 'inject'>; readonly gh: Gh; readonly cwd: string };
type Finish = (intent: PublicationIntent) => Promise<boolean>;
/** A merge that was not made, as the dispatch says it: in whose words, and whether anything was sent. */
export type MergeRefusal = { readonly said: string; readonly sent: boolean };
/** Why no merge stands: `refused`, GitHub's own no, with nothing left to look for; `closed`, its PR is no longer open. */
export type MergeStop = { readonly said: string; readonly refused?: true; readonly closed?: true };
const stop = (said: string): Result<never, MergeStop> => err({ said });
const unresolved = 'GitHub merge is unconfirmed; Briefy will read its existing outcome without sending another merge';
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
/** What a dispatched merge came to. `no`: the dispatch's own definite no, which an open PR confirms: the attempt is taken
 *  back and its PR is read and repaired as before it. A PR closed without merging ends the attempt the same way. */
const observeMerge = async (d: Deps, intent: PublicationIntent, finish: Finish, no?: MergeRefusal): Promise<Result<void, MergeStop>> => {
  const target = intent.merge;
  if (target === undefined) return stop('merge intent is missing');
  const remote = await publicationObservation(d.gh, d.cwd, intent, target.number);
  if (!remote.ok) return unread(d, intent, { error: remote.error, no });
  if (remote.value.state === 'closed') return takenBack(d, intent, { said: 'the PR was closed without merging', closed: true });
  if (remote.value.state === 'open' && no !== undefined) return refusedBack(d, intent, no);
  const mergedSha = remote.value.state === 'merged' ? remote.value.mergedSha : null;
  if (mergedSha === null || !/^[0-9a-f]{40,64}$/u.test(mergedSha)) return stop(unresolved);
  return await finish({ ...intent, merge: { ...target, mergedSha } }) ? ok(undefined) : stop('GitHub merged the captured artifact, but current work changed or local confirmation failed; no current work was marked merged');
};
const refusedBack = (d: Deps, intent: PublicationIntent, no: MergeRefusal): Result<never, MergeStop> => takenBack(d, intent, no.sent ? { said: no.said, refused: true } : { said: no.said });
const takenBack = (d: Deps, intent: PublicationIntent, why: MergeStop): Result<never, MergeStop> => {
  const back = restorePublication(d, intent);
  return back.ok ? err(why) : stop(`${unresolved} (${back.error.message})`);
};
/** A definite no needs no reading to be one: its head may have moved meanwhile, which the reading of this head refuses. */
const unread = (d: Deps, intent: PublicationIntent, why: { readonly error: string; readonly no: MergeRefusal | undefined }): Result<never, MergeStop> =>
  why.no === undefined ? stop(why.error) : refusedBack(d, intent, why.no);
/** A crash, timeout or merge queue leaves a read-only attempt, even when its caller/permissions later change. Null where
 *  none is pending, or the pending one's PR was closed: the watch then reads the PR as any other. */
export const reconcileMerge = async (d: Deps, pr: PrRow, finish: Finish): Promise<Result<void, MergeStop> | null> => {
  const read = readPublication(d.store, d.cwd, pr.workId);
  if (!read.ok) return stop(read.error.message);
  if (read.value?.merge === undefined || read.value.state !== 'creating') return null;
  const seen = await observeMerge(d, read.value, finish);
  return !seen.ok && seen.error.closed === true ? null : seen;
};
const claimMerge = (d: Deps, intent: PublicationIntent, permission: () => Result<void, string>): Result<PublicationIntent, string> => {
  const allowed = permission();
  if (!allowed.ok) return allowed;
  const started: PublicationIntent = { ...intent, state: 'creating' };
  const saved = savePublication(d, started, 'planned');
  return saved.ok ? ok(started) : err(saved.error.message);
};
/** A success, and any error but a definite no, may conceal an accepted merge/queue operation. Only readback settles it. */
const refusalOf = (sent: Result<Result<string, MergeRefusal>, Error>): MergeRefusal | undefined =>
  sent.ok && !sent.value.ok && (!sent.value.error.sent || definite(sent.value.error.said)) ? sent.value.error : undefined;
type MergeEffect = { readonly binding: string; readonly dispatch: (intent: PublicationIntent) => Promise<Result<string, MergeRefusal>>; readonly finish: Finish; readonly permission: () => Result<void, string> };
/** The base an open PR's merge would go into. */
const openBase = async (d: Deps, pr: PrRow): Promise<Result<string, string>> => {
  const target = targetOf(pr);
  if (!target.ok) return target;
  const remote = await publicationObservation(d.gh, d.cwd, target.value, pr.number);
  if (!remote.ok) return remote;
  return remote.value.state === 'open' ? ok(remote.value.baseSha) : err('the merge target is no longer open');
};
export const dispatchMerge = async (d: Deps, pr: PrRow, { binding, dispatch, finish, permission }: MergeEffect): Promise<Result<void, MergeStop>> => {
  const baseSha = await openBase(d, pr);
  if (!baseSha.ok) return stop(baseSha.error);
  const planned = await planPublication(d, d.gh, d.cwd, { workId: pr.workId, branch: pr.branch, head: pr.branch, base: pr.base, merge: { pr, binding, baseSha: baseSha.value } });
  if (!planned.ok) return stop(planned.error);
  const intent = planned.value;
  if (intent.merge === undefined) return stop('another publication is unresolved; no merge was attempted');
  if (intent.state === 'creating') return observeMerge(d, intent, finish);
  if (intent.state !== 'planned') return stop('another publication is unresolved; no merge was attempted');
  const checked = await checkPublication(d.store, d.cwd, intent, pr);
  if (!checked.ok) return stop(checked.error);
  const started = claimMerge(d, intent, permission);
  if (!started.ok) return stop(started.error);
  return observeMerge(d, started.value, finish, refusalOf(await tryCatch(() => dispatch(started.value))));
};

/** What its owner made of a recorded PR on GitHub, whatever head they left it at; null where that cannot be read of this PR. */
export const ownersPr = async (d: Pick<Deps, 'gh' | 'cwd'>, pr: PrRow): Promise<{ readonly state: 'open' | 'closed' | 'merged'; readonly headSha: string; readonly mergedSha: string | null } | null> => {
  const target = publicationTarget(pr.url, pr.number);
  if (!target.ok) return null;
  const remote = await publicationObservation(d.gh, d.cwd, { target: target.value, head: pr.branch, base: pr.base }, pr.number);
  return remote.ok ? remote.value : null;
};

/** An external PR fact may be recorded without certifying a later or unverified local request. */
export const observeExternalMerge = async (d: Deps, previous: PrRow, say: (line: string) => void, finish: (pr: PrRow, intent: PublicationIntent | null, mergedSha: string | null) => Promise<boolean>): Promise<void> => {
  const current = d.store.prOf(previous.workId);
  if (!current.ok || current.value === null) return;
  const pr = current.value, target = targetOf(pr);
  if (!target.ok) { say(target.error); return; }
  const remote = await ownersPr(d, pr);
  if (remote?.state !== 'merged') { say('GitHub merge identity/outcome is unconfirmed; no work was marked merged'); return; }
  const intent = remote.headSha === pr.pushed ? externalEvidence(d, pr) : null;
  if (intent === null) say(`PR #${String(pr.number)} merged externally; current work lacks matching captured completion/request evidence and was not marked merged`);
  const now = d.store.prOf(pr.workId);
  if (!now.ok || JSON.stringify(now.value) !== JSON.stringify(pr)) return;
  await finish(pr, intent, remote.mergedSha);
};
const externalEvidence = (d: Deps, pr: PrRow): PublicationIntent | null => {
  const read = readPublication(d.store, d.cwd, pr.workId);
  if (!read.ok || read.value === null) return null;
  const intent = read.value;
  return intent.state === 'confirmed' && samePublicationPr(intent, pr) && publicationWorkCurrent(d.store, intent).ok ? intent : null;
};

const samePublicationPr = (intent: PublicationIntent, pr: PrRow): boolean => {
  const target = intent.merge ?? intent.update ?? intent.published;
  return target?.number === pr.number && target.url === pr.url &&
    pr.url === `https://${intent.target}/pull/${String(pr.number)}` && repoKey(pr.repo) === intent.repo &&
    intent.head === pr.branch && intent.base === pr.base && intent.sha === pr.pushed;
};
