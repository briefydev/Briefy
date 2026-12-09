// Updates use the same protected publication receipt as creation; a dispatched effect is only reconciled.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { PrRow } from '../memory/store.js';
import { gh as realGh } from './gh.js';
import { proofBody, videoIn } from './pr-body.js';
import { planPublication, readPublication, savePublication, checkedPushPublication, type PublicationIntent } from './pr-publication.js';
import { publicationRemote, publicationTarget, publicationUnresolved } from './pr-publication-remote.js';
import type { PrDeps } from './pr-open.js';

type Update = { readonly workId: string; readonly branch: string; readonly head: string; readonly pr: PrRow; readonly check: (intent: PublicationIntent) => Promise<Result<string, string>> };
const confirmedTarget = (intent: PublicationIntent, pr: PrRow): boolean => {
  const target = intent.update ?? intent.published;
  return intent.state === 'confirmed' && intent.merge === undefined && intent.sha === pr.pushed && target?.number === pr.number && target.url === pr.url;
};
const replaySnapshot = (d: PrDeps, repo: string, at: Update, intent: PublicationIntent): boolean => {
  const receipt = readPublication(d.store, repo, at.workId), pr = d.store.prOf(at.workId);
  return receipt.ok && pr.ok && JSON.stringify(receipt.value) === JSON.stringify(intent) && JSON.stringify(pr.value) === JSON.stringify(at.pr);
};
/** A completed request is read back under its original identity, with current work checked on both sides of I/O. */
const completedReplay = async (d: PrDeps, repo: string, at: Update, intent: PublicationIntent): Promise<boolean> => {
  if (!confirmedTarget(intent, at.pr) || !replaySnapshot(d, repo, at, intent)) return false;
  const current = await at.check(intent);
  if (!current.ok) return false;
  const observed = await publicationRemote(d.gh ?? realGh, repo, intent, at.pr.number);
  if (!observed.ok || observed.value.body !== intent.body) return false;
  const final = await at.check(intent);
  return final.ok && replaySnapshot(d, repo, at, intent);
};
type PendingEffect = PublicationIntent & { readonly state: 'pushing' | 'pushed' | 'creating' };
const unconfirmedEffect = (intent: PublicationIntent | null): intent is PendingEffect => intent !== null && intent.state !== 'confirmed' && intent.state !== 'planned';
const planUpdate = async (d: PrDeps, repo: string, at: Update): Promise<Result<PublicationIntent, string>> => {
  const pending = readPublication(d.store, repo, at.workId);
  if (!pending.ok) return err(pending.error.message);
  if (unconfirmedEffect(pending.value)) {
    return pending.value.update === undefined ? err(publicationUnresolved) : ok(pending.value);
  }
  if (pending.value !== null && await completedReplay(d, repo, at, pending.value)) return ok(pending.value);
  const target = publicationTarget(at.pr.url, at.pr.number);
  if (!target.ok) return target;
  const before = await publicationRemote(d.gh ?? realGh, repo, { target: target.value, head: at.pr.branch, base: at.pr.base, sha: at.pr.pushed }, at.pr.number);
  if (!before.ok) return before;
  return planPublication(d, d.gh ?? realGh, repo, { workId: at.workId, branch: at.branch, head: at.head, base: at.pr.base, update: {
    pr: at.pr, remoteBody: before.value.body,
    body: (words) => proofBody(d.store, { id: at.workId, ...words, video: videoIn(before.value.body) }),
  } });
};
const editUpdate = async (d: PrDeps, repo: string, intent: PublicationIntent, at: Update): Promise<Result<PublicationIntent, string>> => {
  const target = intent.update;
  if (target === undefined || intent.body === undefined) return err('publication update target or body is missing');
  if (intent.state === 'creating') return ok(intent);
  const before = await publicationRemote(d.gh ?? realGh, repo, intent, target.number);
  if (!before.ok) return before;
  if (before.value.body !== target.remoteBody) return err(publicationUnresolved);
  const current = await at.check(intent);
  if (!current.ok) return current;
  const next: PublicationIntent = { ...intent, state: 'creating' };
  const saved = savePublication(d, next, 'pushed');
  if (!saved.ok) return err(saved.error.message);
  // A refusal or lost reply does not authorize another edit. Exact readback below decides what is known.
  await tryCatch(() => (d.gh ?? realGh)(repo, ['pr', 'edit', String(target.number), '--repo', intent.target, '--body', intent.body ?? '']));
  return ok(next);
};
const confirmUpdate = (d: PrDeps, intent: PublicationIntent): Result<void, Error> => d.store.transaction(() => {
  const saved = savePublication(d, { ...intent, state: 'confirmed' }, 'creating');
  return saved.ok ? d.store.keepPr(intent.workId, { pushed: intent.sha }) : saved;
});
export const updatePublication = async (d: PrDeps, repo: string, at: Update): Promise<Result<string, string>> => {
  const planned = await planUpdate(d, repo, at);
  if (!planned.ok) return planned;
  // Exact current work and authoritative body readback above establish a completed replay without a new intent.
  if (planned.value.state === 'confirmed') return ok(planned.value.sha);
  const pushed = await checkedPushPublication(d, repo, planned.value, (intent) => at.check(intent));
  if (!pushed.ok) return pushed;
  const edited = await editUpdate(d, repo, pushed.value, at);
  if (!edited.ok) return edited;
  return observeUpdate(d, repo, at, edited.value);
};
const observeUpdate = async (d: PrDeps, repo: string, at: Update, intent: PublicationIntent): Promise<Result<string, string>> => {
  const target = intent.update;
  if (target === undefined) return err(publicationUnresolved);
  const current = await at.check(intent);
  if (!current.ok) return current;
  const observed = await publicationRemote(d.gh ?? realGh, repo, intent, target.number);
  if (!observed.ok) return observed;
  if (observed.value.body !== intent.body) return err(publicationUnresolved);
  const saved = confirmUpdate(d, intent);
  return saved.ok ? ok(intent.sha) : err(`PR update is externally observed but not confirmed locally: ${saved.error.message}`);
};
