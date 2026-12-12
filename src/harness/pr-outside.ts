// What a PR's owner does of it on GitHub, recorded as their doing: a merge, a close, and — of a stopped PR, which stays
// theirs — nothing else. Eight stopped PRs their owner had merged still read "stopped" sixteen days on (2026-11-24).
import { observeExternalMerge, ownersPr } from './pr-merge.js';
import { recordMergedPr } from './pr-merge-landed.js';
import { rowNow } from './pr-known.js';
import { sayPr, sayPrState } from './pr-open.js';
import type { PrActs } from './pr-cards.js';
import { readPr, type PrView } from './pr-read.js';
import type { PrWatchDeps } from './pr-watch.js';
import type { Result } from '../core/result.js';
import type { PrRow } from '../memory/store.js';
import { rowSaved } from './row-news.js';

/** A stopped PR is read this seldom: an old one nobody merges or closes stays stopped for good. */
const STOPPED_EVERY_MS = 600_000;

export const WATCHED: ReadonlySet<string> = new Set(['open', 'waiting']);

export const mergedOutside = (d: PrWatchDeps, pr: PrRow): Promise<void> =>
  observeExternalMerge(d, pr, (line) => { sayPr(d, pr.workId, line); }, (current, intent, mergedSha) => recordMergedPr(d, current, { briefy: false, work: intent !== null, mergedSha, ...(intent === null ? {} : { external: intent }) }));
export const closedOutside = (d: Pick<PrWatchDeps, 'store' | 'bus'>, pr: PrRow): void => {
  rowSaved(d.bus, pr.workId, sayPrState(d, pr, { state: 'closed', fromStates: ['open', 'waiting', 'stopped', 'closed'] }, `PR #${String(pr.number)} was closed without merging — Briefy stopped watching it · ${pr.url}`));
};

/** A stopped PR stays its owner's: all that is read of it is whether they merged or closed it. */
export const readStopped = async (d: PrWatchDeps, pr: PrRow): Promise<void> => {
  const read = await ownersPr(d, pr);
  const now = rowNow(d, pr);
  if (now?.state !== 'stopped') return;
  if (read?.state === 'merged') await mergedOutside(d, now);
  if (read?.state === 'closed') closedOutside(d, now);
};

/** Whether a PR is to be read now: every one watched, and a stopped one now and then. */
export const readsDue = (): ((pr: PrRow) => boolean) => {
  const looked = new Map<string, number>();
  return (pr) => {
    if (pr.state !== 'stopped') return WATCHED.has(pr.state);
    if (Date.now() - (looked.get(pr.workId) ?? 0) < STOPPED_EVERY_MS) return false;
    looked.set(pr.workId, Date.now());
    return true;
  };
};

/** What is wrong with a card asked of that head, or null where its PR still stands under it; a read that failed says nothing. */
const outgrown = (pr: PrRow, head: string, view: Result<PrView, string>): 'over' | 'moved' | null => {
  if (!WATCHED.has(pr.state) || (view.ok && view.value.state !== 'OPEN')) return 'over';
  return view.ok && view.value.head !== head ? 'moved' : null;
};
/** A PR is read under its card: merged, closed, moved or stopped meanwhile, its card comes down and the next tick reads it again. */
export const readUnderCard = async (d: PrWatchDeps, acts: PrActs, pr: PrRow): Promise<void> => {
  const view = await readPr(d.gh, d.cwd, pr.number);
  const head = acts.held(pr.workId), why = head === null ? null : outgrown(pr, head, view);
  if (why === null) return;
  acts.down(pr.workId);
  if (why === 'moved') sayPr(d, pr.workId, `PR #${String(pr.number)} moved on GitHub — its card came down · ${pr.url}`);
};
