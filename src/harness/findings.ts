// **What the review of a task found, read back off the store** — one reader, so `/review`, `/report` and
// `/dismiss` cannot disagree about what was said (T57 row 2).
//
// A session review left its findings on its own row's report. A one-call review has no row, so its findings
// lived in the `task.reviewed` event and nowhere a command could reach: on the developer drive (2026-09-21)
// `/review 1` said `0 must-fix` and `/report 1` listed none while four stood. The verdict files the list on the
// reviewed task itself now (`review_findings`, v27), whichever shape the review took; a task reviewed before
// v27 still reads through its review row, so an existing board answers as it always did.
//
// **And a review on record is read, never re-run** (2026-09-22 drive, row 2). The list was reachable from here
// and no command took it: `/review 6` filed a *second paid review* ($0.80) over three `must-fix` already in the
// store, and pointed at a `/report 6` that drew none of them. `reviewOnRecord` is what a door answers with
// before it spends, and it is the same list `/report` and the review pane draw.
import type { Finding } from '../core/hunks.js';
import { parsed } from '../core/json.js';
import { asMode } from '../core/intent.js';
import { ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { parseWorkerOutput } from '../workers/report.js';
import { WORK_OVER, taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import { latestCompletion } from '../memory/task-completion.js';
import { goalWork } from '../memory/short-jobs.js';
import { outOfCrew } from './crew.js';
import { REVIEW_UNREAD, reviewRan } from './reviewed.js';
import { blockingIn, mustFixLine } from './severity.js';
import { shortReview } from './review-session.js';
import { recordStands } from './review-state.js';
import { chainOf, fixesIn } from './fix-line.js';

/** A findings list out of JSON, in either shape the store holds one: the bare array the verdict files on a
 *  task, and the `{ findings: [...] }` a worker's report is. One malformed item is dropped, never the list. */
const findingsIn = (json: string): readonly Finding[] => {
  const read = parsed(json);
  const list = Array.isArray(read) ? read : isObject(read) && 'findings' in read ? read['findings'] : [];
  return Array.isArray(list) ? list.filter((f): f is Finding => isObject(f) && typeof f['claim'] === 'string') : [];
};

/** The two facts the review pane is handed off the board, in one read of the task table: where its checkout is,
 *  and what the review found. Both are data rather than prose the client re-parses (R20 review). */
export const paneOf = (store: Pick<Store, 'tasks' | 'task'>, id: string): { readonly checkout: string; readonly findings: readonly Finding[] } => {
  // The row by its key (scale step 1): the pane asks on every refresh, and the board is read only for a row filed
  // before verdicts were kept.
  const row = taskIn(store, id);
  const filed = findingsIn(row?.reviewFindings ?? '');
  // A verdict filed on the row is the whole word, empty or not — a round that set its must-fix down clears what the
  // review session's own report still holds (`round-check.ts`); only a row filed before verdicts were kept reads that.
  return { checkout: row?.worktree ?? '', findings: (row?.reviewFindings ?? null) !== null ? filed : findingsIn(taskRows(store).find((r) => r.reviewOf === id && r.report !== null && !shortReview(r))?.report ?? '') };
};

/** How far back a task's trace is read for its verdict: the verdict is one of its last events, so a task's
 *  newest thousand hold it with room for a merge and a fix round after it. */
const TRACE_READ = 1000;

/** The reviewer that ran on this task, as its verdict named it — or `''` where none has. The pane's header used
 *  to name the task's last *worker*, the builder, so a review by one model read as another's (T64 row 3). */
export const reviewerOf = (store: Store, id: string): string => {
  // Its verdicts alone, by the index on type (scale step 1): the pane asks this on every refresh, and the newest
  // thousand of every kind were parsed — the tape decoded with them — to find one.
  const trace = store.events(id, TRACE_READ, ['task.reviewed']);
  const verdict = trace.ok ? trace.value.findLast((e) => e.type === 'task.reviewed' && e.taskId === id) : undefined;
  return verdict?.type === 'task.reviewed' ? verdict.adapter : '';
};

/** What the review said about this task, for everything that is not the pane. */
export const findingsOf = (store: Store, id: string): readonly Finding[] => paneOf(store, id).findings;

/** `blocker src/a.ts:12 — what is wrong`, the one way a finding is written into a printed report — and one the owner
 *  overruled says so after it. */
export const foundLines = (findings: readonly Finding[]): readonly string[] =>
  findings.map((f) => `${f.severity} ${f.path}:${String(f.line)} — ${f.claim}${f.superseded === undefined ? '' : ` (superseded — the owner: ${f.superseded})`}`);

/** The same finding said again: its file and its claim, whatever line it has moved to. */
const restates = (a: Finding, b: Finding): boolean => a.path === b.path && a.claim.trim() === b.claim.trim();

/** **A blocker the owner overruled stays overruled** (S146): a re-check went on raising one the owner had decided
 *  against (task #429). `found` with each finding of `had` the owner overruled kept: restated, it is marked superseded
 *  again; not restated, it is carried, so the next verdict does not wipe the record. */
export const supersededKept = (had: readonly Finding[], found: readonly Finding[]): readonly Finding[] => {
  const over = had.filter((f) => f.superseded !== undefined);
  const marked = found.map((f) => {
    const was = f.superseded === undefined ? over.find((s) => restates(s, f)) : undefined;
    return was?.superseded === undefined ? f : { ...f, superseded: was.superseded };
  });
  return [...marked, ...over.filter((s) => !marked.some((f) => restates(s, f)))];
};

/** A row that has stopped. A review not on one of these has not answered yet. */
/** A fix whose commits a review on record must cover: one that finished, never one still at work or given up. */
const FINISHED: ReadonlySet<string> = new Set(['done', 'merged']);

/** A review row that answered: one that read the change it was given (`reviewed.ts`). The five reviews the
 *  sandbox blocked on this machine are all stored `done` with a report, so "it has a report" is not the same
 *  question as "it reviewed" — and answering the first while asking the second is how `#7 was reviewed and
 *  nothing was found` came to be said of a review that read nothing (row 4). A report that cannot be parsed
 *  is left as it was: unreadable is not a claim, and the row is all the record there is. */
const answered = (r: TaskRow): boolean => {
  // A short job's outer report carries JSON for its caller, not the task's combined verdict.
  if (shortReview(r)) return false;
  const out = r.report === null ? null : parseWorkerOutput(r.report);
  return out?.kind === 'report' ? reviewRan(out) : true;
};

/** **A review is on record even when it found nothing.** The verdict writes `review_findings` on every reviewed
 *  task, `[]` included, so the column's presence is the record and its contents are the news — which is why
 *  "was this reviewed" cannot be asked of a list's length. A task reviewed before v27 is recognised by its
 *  review row instead, the same fallback `paneOf` reads through. */
const reviewedAlready = (row: TaskRow, all: readonly TaskRow[], id: string): boolean => (row.reviewFindings ?? '') !== '' || all.some((r) => r.reviewOf === id && r.report !== null && answered(r));

/** The review row still reading the task, never the fix a one-call review filed against the task itself. */
export const runningReview = (all: readonly TaskRow[], id: string): TaskRow | undefined => all.find((r) => r.reviewOf === id && asMode(r.mode) === 'review' && !WORK_OVER.has(r.state));

/** A completed review on record, with no replacement review still reading the task or failed over its old findings. */
export const reviewFinished = (store: Store, id: string): boolean => {
  const all = taskRows(store);
  const row = all.find((r) => r.id === id);
  return row !== undefined && row.review?.state !== 'failed' && reviewedAlready(row, all, id) && runningReview(all, id) === undefined;
};

/** The count line: what stands in the way, and what was only worth saying. */
const countLine = (findings: readonly Finding[]): string => {
  const blocking = blockingIn(findings).length;
  const notes = findings.length - blocking;
  return [mustFixLine(blocking), ...(notes === 0 ? [] : [`${String(notes)} note${notes === 1 ? '' : 's'}`])].join(' · ');
};

/** **Whether the review on record still answers for this task**: it covers the newest commit it answers for — the
 *  task's own branch head, and every finished fix's in its chain (`fix-line.ts chainOf`), whatever came after it. A
 *  fix that landed after the review and was never re-checked (#2593 of #2568, cut by the restart of 2026-10-28 17:41)
 *  leaves it stale, even once a newer fix failed or was dropped. */
const reviewCovers = (repo: string, all: readonly TaskRow[], row: TaskRow): Promise<boolean> =>
  recordStands(repo, row, chainOf(all, row).filter((f) => f.id !== row.id && FINISHED.has(f.state)));

/** Findings this fix was sent and did not take: a merge reads one a fix took as settled (`merge-wait.ts standingAt`). */
export const unfixed = (findings: readonly Finding[], fixId: string): readonly Finding[] => findings.map((f) => {
  const { fix, ...rest } = f;
  return fix === fixId ? rest : f;
});

/** What `/review <task>` answers before anything is spent: the review already on record, or `null` for the door
 *  to file one. `again` is the developer asking for a fresh review over the record, and it is the only way to
 *  spend — the shape the loop's own door takes (`boot.ts`). A finished review that predates the latest relevant
 *  commit is never the answer (`reviewCovers`): the door files a fresh one, as the restart of 2026-10-28 17:41 needed. */
export const reviewRead = async (store: Store, repo: string, id: string, again: boolean | undefined): Promise<Result<string, string> | null> => {
  const onRecord = again === true ? null : reviewOnRecord(store, id);
  if (onRecord === null) return null;
  const all = taskRows(store);
  const row = all.find((r) => r.id === id);
  if (row === undefined || runningReview(all, id) !== undefined) return ok(onRecord);
  if (!(await reviewCovers(repo, all, row))) return null;
  return ok(onRecord);
};

/** The review this task already has, in the words a developer reads — or `null` where it has none and one has
 *  to be run. A review still in flight is on record too: naming the row it is on is what stops a second one
 *  being filed beside it, which is how the drive paid twice to read one diff. */
export const reviewOnRecord = (store: Store, id: string): string | null => {
  const all = taskRows(store);
  const row = all.find((r) => r.id === id);
  if (row === undefined) return null;
  // A review row, never the fix a one-call review filed against the task itself (`review.ts file`): the first run's
  // `/review 1` said "#1 is being reviewed now, as task #2" of the fix, over a review on record (2026-09-30).
  const running = runningReview(all, id);
  if (running !== undefined) return `#${id} is being reviewed now, as task #${running.id} — its findings land on this row`;
  if (row.review?.state === 'failed') return [
    `#${id} is ${REVIEW_UNREAD}`,
    ...foundLines(paneOf(store, id).findings),
    `/review ${id} again buys another`,
  ].join('\n');
  if (!reviewedAlready(row, all, id)) return null;
  const found = paneOf(store, id).findings;
  return [
    found.length === 0 ? `#${id} was reviewed and nothing was found` : `#${id} was reviewed · ${countLine(found)}`,
    ...foundLines(found),
    `this is the review on record, read not re-run — /review ${id} again spends on another`,
  ].join('\n');
};

/** A task's review as it stands — its fact, its findings and its newest verdict — in the publication fingerprint. */
export const reviewRecordBasis = (store: Store, row: TaskRow): string => {
  const read = store.events(row.id, 1, ['task.reviewed']);
  if (!read.ok) throw read.error;
  return JSON.stringify([row.review, row.reviewFindings, read.value[0] ?? null]);
};
type PublicationReview = { readonly workId: string; readonly head: string; readonly evidence: string | undefined };
const publicationReviewRows = (store: Store, at: PublicationReview): readonly TaskRow[] => {
  const rows = store.tasks();
  if (!rows.ok) throw rows.error;
  if (at.workId.startsWith('g')) return rows.value.filter((row) => goalWork(row, at.workId) && row.reviewOf === null && !outOfCrew(row));
  const own = rows.value.find((row) => row.id === at.workId);
  if (own === undefined) throw new Error('publication work is missing');
  const selected = fixesIn(rows.value, at.workId).filter((row) => {
    const proof = latestCompletion(store, row.id);
    return proof?.head === at.head && proof.receipt === at.evidence;
  });
  return [own, ...selected];
};
export const publicationReviewBasis = (store: Store, at: PublicationReview): string =>
  JSON.stringify(publicationReviewRows(store, at).map((row) => [row.id, row.at, reviewRecordBasis(store, row)]));
