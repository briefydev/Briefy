// **A pull request the person asked for goes out once its review passed** (the fourth 17-job matrix, 2026-12-01): devjson's
// request said "A pull request is open with the change", the review found nothing to fix, and the branch waited on
// "Push the branch of #1 to origin?" while a plain agent CLI had pushed. Where the request asked for a pull request — the
// reading the offer of #571 uses (`words.ts asksForPr`) — finished work clear of must-fix is pushed, and its PR opened
// where origin is GitHub, as part of finishing (`disposition.ts`). The rules still decide each act (`pr-open.ts
// mayPublish`): a "never push" refuses it, and an "ask me first" has nobody to ask, so the offer stays. Nor on the dials
// where every outward act asks (manual) or nothing is made (plan), nor onto a branch work lands on.
import { asksForPr } from '../core/words.js';
import type { EventBus } from '../core/events.js';
import type { Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import type { Profile } from './modes.js';

/** What the row and the news say of work Briefy published as asked: the news says it (`front-wake.ts alertLine`). */
export const PUBLISHED_AS_ASKED = 'published as you asked';
/** …and of work it did not, with why: the news says that too, so a PR job always ends on one line in the chat. */
export const NOT_PUBLISHED = 'not published by itself';
/** The dials on which nothing goes out by itself. */
const ASKS_FIRST: ReadonlySet<Profile> = new Set(['manual', 'plan']);
/** Branches no work is pushed onto by itself: where work lands. */
const PROTECTED: ReadonlySet<string> = new Set(['main', 'master']);

/** Whether this finished work goes out by itself: alone (not a goal's part, no review), done, clear of must-fix, its
 *  request asking for a pull request, on a dial that acts, on a branch of its own. */
const publishesAsAsked = (row: Pick<TaskRow, 'state' | 'goalId' | 'mode' | 'brief' | 'branch' | 'landsOn'>, o: { readonly profile: Profile; readonly blocking: number }): boolean => {
  const branch = row.branch ?? '';
  if (o.blocking > 0 || ASKS_FIRST.has(o.profile) || row.goalId !== null || row.state !== 'done' || row.mode === 'review') return false;
  return branch !== '' && !PROTECTED.has(branch) && branch !== row.landsOn && asksForPr(row.brief);
};

type Publishing = { readonly store: Pick<Store, 'prOf' | 'updateTask'>; readonly bus: Pick<EventBus, 'emit'>; readonly profile: () => Profile; readonly publish?: (taskId: string) => Promise<Result<string, string>> };
/** Said on the row and to every client, and as news whether it went out or not (`front-wake.ts`). */
const sayPr = (d: Publishing, taskId: string, detail: string): void => {
  d.store.updateTask(taskId, { lastAction: detail });
  d.bus.emit({ type: 'task.alert', taskId, kind: 'pr', detail });
};
/** **One closing line** (the fifth 17-job matrix, 2026-12-01: devjson ended on "1 must-fix standing" and no summary):
 *  what changed, the checks it ran, and where it went or why not. */
const closing = (row: TaskRow, head: string, out: string): string =>
  [`${head} — ${row.summary.trim() === '' ? '' : `${row.summary.trim()} · `}${row.checks.trim() === '' ? '' : `checks: ${row.checks.trim()} · `}`, out].join('');

/** **The pull request asked for, published** once its review passed with `blocking` must-fix: said on the row and as news,
 *  and no push is offered after it (`task.landing` `pushed`). Where the rules refuse it, the row says why and the offer
 *  stays. Never twice: a PR kept, or one the store cannot read, is left alone. Nothing with no `publish` (a test). Whether
 *  it went out. */
export const publishedAsAsked = async (d: Publishing, row: TaskRow, blocking: number): Promise<boolean> => {
  if (d.publish === undefined || !publishesAsAsked(row, { profile: d.profile(), blocking })) return false;
  const kept = d.store.prOf(row.id);
  if (!kept.ok || kept.value !== null) return false;
  const out = await d.publish(row.id);
  if (!out.ok) { sayPr(d, row.id, closing(row, NOT_PUBLISHED, out.error)); return false; }
  d.bus.emit({ type: 'task.landing', taskId: row.id, branch: row.branch ?? '', landsOn: row.landsOn ?? '', pushed: row.branch ?? '' });
  sayPr(d, row.id, closing(row, PUBLISHED_AS_ASKED, out.value));
  return true;
};
