// **What one request has spent** (the architecture plan, "Budget and context": one request has one total budget; chat,
// planning, reviews and repairs all count). One reading: every task bound to the request — its reviews, fixes and
// repairs are filed under it (`accounting-parent.ts fileChild`), read by `work-request.ts requestTasks` — and every call
// it made, each ledger row once (`memory/store-usage.ts requestUsage`), weighed as a goal's room and a task's budget weigh them (`spend.ts
// spentOf`, a cache read at the table's typical weight). Usage that is not settled is said, never read as zero.
import { err, ok, type Result } from '../core/result.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Store } from '../memory/store.js';
import { plural } from '../core/words.js';
import { cachedInputRatio } from '../providers/models.js';
import { humanTokens } from './front-format.js';
import { spentOf } from './spend.js';

type RequestSpend = { readonly weighted: number; readonly tasks: number; readonly unknown: readonly string[] };

/** The request's spend, or the error that kept its ledger from being read: never a total of nothing. What a request's
 *  room is held against (`request-room.ts`) and what `/report` says. */
export const requestSpend = (store: Store, request: RequestIdentity): Result<RequestSpend, Error> => {
  const tasks = store.requestTasks(request);
  if (!tasks.ok) return tasks;
  const read = store.requestUsage(request, tasks.value);
  if (!read.ok) return read;
  const native: string[] = [];
  for (const taskId of tasks.value) {
    const issues = store.nativeUsageIssues({ taskId });
    if (!issues.ok) return err(issues.error);
    native.push(...issues.value);
  }
  const { rows, unsettled } = read.value, ratio = cachedInputRatio(null);
  const blind = rows.filter((row) => row.cacheKnown === false).length;
  const unknown = [
    ...native,
    ...(unsettled.length === 0 ? [] : [`${plural(unsettled.length, 'call')} not settled`]),
    ...(blind === 0 ? [] : [`${plural(blind, 'turn')} with no cache counts`]),
  ];
  return ok({ weighted: rows.reduce((n, row) => n + spentOf(row, ratio).weighted, 0), tasks: tasks.value.length, unknown });
};

/** The `/report` line for work bound to a request, or none: what the whole request has spent so far, beside the task's
 *  own usage lines. Work filed before requests were recorded has none, and says nothing. */
export const requestLines = (store: Store, work: { readonly kind: 'task' | 'goal'; readonly id: string }): readonly string[] => {
  const row = work.kind === 'task' ? store.task(work.id) : store.goal(work.id);
  if (!row.ok || row.value === null) return [];
  const request = store.workRequest({ kind: work.kind, id: work.id, at: row.value.at });
  if (!request.ok) return [`its request could not be read — ${request.error.message}`];
  if (request.value === null) return [];
  const spent = requestSpend(store, request.value);
  if (!spent.ok) return [`its request's ledger could not be read — ${spent.error.message}`];
  const { weighted, tasks, unknown } = spent.value;
  const said = `its request so far: ${humanTokens(Math.round(weighted))} weighted tokens over ${plural(tasks, 'task')} and the calls made for it`;
  return [unknown.length === 0 ? said : `${said} · not all known: ${unknown.join('; ')}`];
};
