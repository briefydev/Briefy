// What a worker's leg left, made ready for the verifier: a report written from git when it sent none, a conflict heard
// instead of graded, and a summary held to a headline.
import type { Result } from '../core/result.js';
import { cutToHeadline, HEADLINE_CHARS, headlineFault, headlineOf, type Report } from '../workers/report.js';
import type { TaskChecks } from './checks.js';
import { afterConflict, conflictOf, sidesOf } from './conflict.js';
import { proofContradicted } from './proof-conflict.js';
import { KILL } from '../core/budgets.js';
import type { Progress, TaskRunnerOptions } from './legs.js';
import { grantRefusal } from './retry-limits.js';
import type { Next, Refusals } from './recourse.js';
import { salvaged } from './salvage.js';

/** **Past the limit, cut here** (decision 26, 2026-11-16): a summary over the limit whose own first sentence is a headline
 *  is cut to it at once, the whole kept in `notes`. Sending it back was a model call to shorten one line: on the
 *  16 November bench "the summary is 94 characters, over 90" cost a second leg of 57k tokens. */
const cutsClean = (summary: string): boolean => summary.trim().length > HEADLINE_CHARS && headlineFault(headlineOf(summary)) === '';

/** **A summary is a headline** (the owner, 2026-10-15): one written as a story goes back to its worker once for a short
 *  rewrite, with the reasoning sent to `notes`; one only too long is cut here (`cutsClean`). Bounded: a second story is
 *  not sent back again — its headline is taken from its first line and the whole of it kept in `notes`, for the trace.
 *  A report written from git (`salvage.ts`) and a review's are taken as they are. */
const headlined = (o: TaskRunnerOptions, p: Pick<Progress, 'taskId' | 'mode' | 'request' | 'stopRevision'>, { said, report }: { readonly said: Result<Report, string>; readonly report: Report }, l: Refusals): Report | { readonly retry: string } => {
  const fault = p.mode === 'review' || !said.ok ? '' : headlineFault(report.summary);
  if (fault === '') return report;
  if (l.rewritten !== true && !cutsClean(report.summary)) {
    const retry = `${fault} — send the same report again with summary as one headline line under ${String(HEADLINE_CHARS)} characters saying what changed (no story, no commit hashes); put your reasoning in notes.`;
    grantRefusal(o, p, l, { rewritten: true, sent: retry });
    return { retry };
  }
  return cutToHeadline(report);
};

/** What a leg left, made ready for the verifier (lever 2b and lever 4): a report written from git when the worker
 *  committed but sent none (`salvage.ts`), and a conflict heard instead of graded (`conflict.ts`). `report` is what to verify, from `base` (`diff-base.ts`), by `checks` (`checks.ts
 *  taskChecks`); any other answer is the leg's outcome, or the next leg's input — a diff base or a checks commit git
 *  failed to read is the outcome, in git's words. */
export const readied = async (o: TaskRunnerOptions, p: Progress, leg: { readonly said: Result<Report, string>; readonly cwd: string; readonly base: Result<string, string>; readonly checks: Result<TaskChecks, string> }, l: Refusals): Promise<{ readonly report: Report; readonly base: string; readonly checks: TaskChecks } | Next> => {
  if (!leg.base.ok) return { outcome: leg.base };
  if (!leg.checks.ok) return { outcome: leg.checks };
  const report = await salvaged(leg.said, { ...leg, base: leg.base.value });
  if (!report.ok) return { outcome: report };
  const conflict = conflictOf(report.value);
  const sides = sidesOf(report.value);
  const proofSettled = conflict === '' || l.retries >= KILL.verifyRetries ? null : await proofContradicted(o.store, p.taskId, [conflict, ...sides].join('\n'), { cwd: leg.cwd, base: leg.base.value });
  if (proofSettled !== null) {
    grantRefusal(o, p, l, { retries: l.retries + 1, sent: proofSettled });
    return { retry: proofSettled };
  }
  if (conflict !== '') return afterConflict(o, p, { conflict, sides }, l);
  const face = headlined(o, p, { said: leg.said, report: report.value }, l);
  return 'retry' in face ? face : { report: face, base: leg.base.value, checks: leg.checks.value };
};

