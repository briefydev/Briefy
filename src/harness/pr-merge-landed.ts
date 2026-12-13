// Commit the observed merge, its exact publication proof and carried tasks as one local transaction.
import { err, ok, toError, type Result } from '../core/result.js';
import type { PrRow } from '../memory/store.js';
import type { PrWatchDeps } from './pr-watch.js';
import { publicationWorkCurrent, savePublication, type PublicationIntent } from './pr-publication.js';
import { sayPr, sayPrState as savePrState } from './pr-open.js';
import { goalTasksMerged, taskFixesMerged } from './goal-tasks.js';
import { git } from './results.js';
import { syncBase } from './base-sync.js';
import { checkOwnPermission } from './judge.js';
import { rowSaved } from './row-news.js'; import { heldNames } from '../workers/branch-names.js';

type Landing = { readonly briefy: boolean; readonly intent?: PublicationIntent; readonly external?: PublicationIntent; readonly work?: boolean; /** The commit GitHub merged it as, where its owner did. */ readonly mergedSha?: string | null };
const MERGED_AS = 'merged-as:';
const mergedMarks = (by: Landing): readonly string[] => {
  const sha = by.intent?.merge?.mergedSha ?? by.mergedSha;
  return typeof sha === 'string' ? [`${MERGED_AS}${sha}`] : [];
};
/** The commit a merged PR put on its base, or null where none was recorded. */
export const mergedAs = (pr: PrRow): string | null =>
  pr.state === 'merged' ? pr.seen.findLast((mark) => mark.startsWith(MERGED_AS))?.slice(MERGED_AS.length) ?? null : null;
const prepareLanding = (d: PrWatchDeps, by: Landing): Result<void, Error> => {
  if (by.intent !== undefined) return savePublication(d, { ...by.intent, state: 'confirmed' }, 'creating');
  return by.external === undefined ? ok(undefined) : publicationWorkCurrent(d.store, by.external);
};

/** A local landing may have recorded the work before this PR's next GitHub read. */
const markLandedWork = (d: PrWatchDeps, pr: PrRow, { auto }: { readonly auto: boolean }): Result<void, Error> => {
  const read = pr.workId.startsWith('g') ? d.store.goal(pr.workId) : d.store.task(pr.workId);
  if (!read.ok) return read;
  if (read.value === null) return err(new Error('Work disappeared during merge reconciliation'));
  if (read.value.state === 'merged') return ok(undefined);
  const expectedState = read.value.state;
  const saved = pr.workId.startsWith('g')
    ? d.store.writeRowEvent(
      { kind: 'goal', id: pr.workId, expectedState, patch: { state: 'merged', fromStates: ['planning', 'awaiting', 'running', 'done', 'failed', 'dropped'] } },
      { type: 'goal.merged', goalId: pr.workId, branch: pr.branch, into: pr.base, repo: pr.repo, at: Date.now() }, d.bus.inject)
    : d.store.writeRowEvent(
      { kind: 'task', id: pr.workId, expectedState, patch: { state: 'merged', fromStates: ['queued', 'running', 'verifying', 'paused', 'blocked', 'done', 'failed', 'dropped'] } },
      { type: 'task.merged', taskId: pr.workId, branch: pr.branch, files: [], auto, into: pr.base, repo: pr.repo, at: Date.now() }, d.bus.inject);
  return saved.ok ? ok(undefined) : saved;
};

/** **Its branch off GitHub once Briefy merged it**, never by `gh pr merge --delete-branch`, which deletes the local branch
 *  too and switches the checkout it runs in; never the default or a protected branch. A failed delete is said; the merge stands. */
const dropHead = async (d: PrWatchDeps, pr: PrRow, [host = '', ...name]: readonly string[]): Promise<void> => {
  const api = (path: string, ...args: readonly string[]): ReturnType<PrWatchDeps['gh']> => d.gh(d.cwd, ['api', '--hostname', host, `repos/${name.join('/')}${path}`, ...args]);
  const [home, guard] = await Promise.all([api('', '--jq', '.default_branch'), api(`/branches/${pr.branch}`, '--jq', '.protected')]);
  const gone = !home.ok ? home : !guard.ok ? guard : home.value.trim() === pr.branch || guard.value.trim() !== 'false' ? err('it is the repo’s default or a protected branch') : await api(`/git/refs/heads/${pr.branch}`, '-X', 'DELETE');
  if (!gone.ok) sayPr(d, pr.workId, `PR #${String(pr.number)}: Briefy did not delete its branch ${pr.branch} on GitHub — ${gone.error}`);
  else if ((await git(d.cwd, ['update-ref', '-d', `refs/remotes/origin/${pr.branch}`])).ok) await heldNames(d.repo, d.store);
};

/** Only current captured work is certified; an external PR fact may be recorded on its own. */
export const recordMergedPr = async (d: PrWatchDeps, pr: PrRow, by: Landing): Promise<boolean> => {
  const auto = by.briefy;
  const line = `PR #${String(pr.number)} merged into ${pr.base} on GitHub${auto ? ' — Briefy requested the merge of its captured head' : ''} · ${pr.url}`;
  const prepare = (): Result<void, Error> => prepareLanding(d, by);
  const finish = (): Result<void, Error> => d.store.transaction(() => {
    const current = d.store.prOf(pr.workId);
    if (!current.ok) return current;
    if (current.value === null || JSON.stringify(current.value) !== JSON.stringify(pr)) throw new Error('PR changed during merge reconciliation');
    if (current.value.state === 'merged') return ok(undefined);
    const kept = savePrState(d, current.value, { state: 'merged', fromStates: ['open', 'waiting', 'stopped'], seen: [...current.value.seen, ...mergedMarks(by)] }, line);
    if (!kept.ok) return kept;
    return by.work === false ? ok(undefined) : markLandedWork(d, pr, { auto });
  });
  if (pr.workId.startsWith('g') && by.work !== false) {
    try {
      await goalTasksMerged(d.store, git, d.cwd, { id: pr.workId, branch: pr.branch, prepare, finish });
    } catch (error) {
      rowSaved(d.bus, pr.workId, err(toError(error)));
      return false;
    }
  } else if (!rowSaved(d.bus, pr.workId, d.store.transaction(() => { const prepared = prepare(); return prepared.ok ? finish() : prepared; }))) return false;
  // A task's finished fixes went with its PR; marked after the merge is saved, and never in its way (`goal-tasks.ts`).
  // Read against the head the PR was merged at, which `finish` has just proved unchanged — never the branch by name.
  // Not where only the PR's own fact was recorded (`work: false`): no work of Briefy's is certified landed there.
  else if (!pr.workId.startsWith('g') && by.work !== false) await taskFixesMerged(d.store, git, d.cwd, { id: pr.workId, head: pr.pushed });
  if (by.intent !== undefined) await dropHead(d, pr, by.intent.target.split('/'));
  // The owner's `main` follows (2026-09-25): the next PR's "before" and the owner's own checkout both read it.
  const why = await syncBase(d.cwd, pr.base, { mayMerge: d.auto(), guard: () => checkOwnPermission({ store: d.store, unattended: true }, 'merge', `origin/${pr.base} into ${pr.base}`) });
  if (why !== '') sayPr(d, pr.workId, why);
  return true;
};
