// **A big change read whole, in batches, at `low`** (proof run 5, 2026-09-26). One call reads a change or does not review
// it (`review.ts unheld`), and a change past what one call holds went to a reviewer session — minutes of a whole worker
// on the one dial where the owner asked for speed (the Orders page: 14 files). The PR reviewer already reads a big diff
// whole in parallel calls a batch of files each (`pr-review.ts`); the quick review does the same, and is never cut
// and called clean. A batch that cannot be read is the session's again.
import { REVIEW } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import { wholeDiff } from './branch-diff.js';
import type { Rung } from './ladder.js';
import { batches, filesIn } from './pr-review.js';
import { combinedReviews, preparedCalls, reviewInOneCall, type CallInput, type Called } from './review-call.js';
import { touchedFiles } from './review-files.js';
import type { ReviewerJob } from './review-session.js';
import { randomUUID } from 'node:crypto';
import { reviewCheckContext } from './prove.js';

/** **A batch knows it is one** (proof run 7, 2026-09-26): each call read its part as the whole change and called the
 *  files of the other parts missing — "the diff adds only config files", "the diff never adds src/types/index.ts" — six
 *  must-fix on a scaffold that had every one of them, and the goal stood behind them. */
export const partOf = (o: { readonly at: number; readonly of: number; readonly paths: readonly string[] }): string =>
  `This is part ${String(o.at)} of ${String(o.of)} of one change; other calls read the rest. The whole change touches: ${o.paths.join(', ')}. Judge only the files shown here: never call a file missing, or an import unresolved, when its path is in that list.`;

/** Every part on record before the first starts: a restart between two parts must leave the whole batch to ask again. */
const callParts = async (inputs: readonly CallInput[]): Promise<Result<readonly Called[], string>> => {
  const prepared = preparedCalls(inputs);
  if (!prepared.ok) return prepared;
  const called = await Promise.all(prepared.value.map(reviewInOneCall));
  const failed = called.find((c) => !c.ok);
  if (failed?.ok === false) return err(failed.error);
  return ok(called.flatMap((c) => (c.ok ? [c.value] : [])));
};

export const reviewInBatches = async (d: { readonly store: Store; readonly repo: string; readonly row: TaskRow; readonly line: string; readonly decided: string; readonly wrote: string; readonly rungs: readonly Rung[]; readonly job?: ReviewerJob; readonly since?: string }): Promise<Result<Called & { readonly head: string }, string>> => {
  const diff = await wholeDiff(d.store, d.repo, d.row.id, d.since);
  if (!diff.ok) return diff;
  const { head, base } = diff.value;
  const files = filesIn(diff.value.text);
  // One file past what a call holds would be cut: that is never read and called clean — the session reads it.
  if (files.some((f) => f.text.length > REVIEW.oneCallChars)) return err('one file is more than one call reads whole');
  const parts = batches(files, REVIEW.oneCallChars);
  // A clean merge lists files and shows no patch: nobody would be asked, and nothing found is never read off that.
  if (parts.length === 0) return err('no change is shown to read');
  const context = await reviewCheckContext(d.repo, head);
  const job = d.job === undefined ? undefined : { ...d.job, inputState: { ...d.job.inputState, head, base, batchId: randomUUID(), batchSize: parts.length } };
  const inputs = await Promise.all(parts.map(async (part, i): Promise<CallInput> => {
    const text = part.map((f) => f.text).join('');
    const line = parts.length === 1 ? d.line : `${d.line}\n${partOf({ at: i + 1, of: parts.length, paths: files.map((f) => f.path) })}`;
    return { line: `${line}\n\n${context}`, decided: d.decided, diff: text, files: await touchedFiles(d.repo, head, text), wrote: d.wrote, rungs: d.rungs, ...(job === undefined ? {} : { job }) };
  }));
  const read = await callParts(inputs);
  if (!read.ok) return read;
  return ok({ ...combinedReviews(read.value, d.job?.inputState?.reviewInput), head });
};
