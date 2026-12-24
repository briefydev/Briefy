// What a worker's leg left, made ready for the verifier: a report written from git when it sent none, a conflict heard
// instead of graded, and a summary held to a headline.
import { ok, type Result } from '../core/result.js';
import { cutToHeadline, type Report } from '../workers/report.js';
import { faultsIn, mended, reportAgain } from '../workers/report-again.js';
import { TYPE_WANTED } from '../workers/subject-style.js';
import type { TaskChecks } from './checks.js';
import { afterConflict, conflictOf, sidesOf } from './conflict.js';
import type { Progress, TaskRunnerOptions } from './legs.js';
import type { Next, Refusals } from './recourse.js';
import { grantRefusal, keepRefusals } from './retry-limits.js';
import { reviewFindings } from './review-output.js';
import { retyped, salvaged, untypedCommit } from './salvage.js';
import { taskStopReason } from './task-stop.js';

/** **A summary is a headline**: one written longer is cut to its first line here and the whole of it kept in `notes`, never
 *  sent back for a rewrite. A report written from git (`salvage.ts`) and a review's are taken as they are. */
const headlined = (mode: Progress['mode'], said: Result<Report, string>, report: Report): Report => (mode === 'review' || !said.ok ? report : cutToHeadline(report));

/** **A task's summary covers every round of it**: a report is one round's account, and one that only answered a send-back
 *  stood for the whole work. Each round that left work on the branch keeps its headline, a line each, oldest first, so
 *  the headline is the work's, as its landing's title is (`merge-way.ts workSubject`). */
export const overRounds = (mode: Progress['mode'], report: Report, l: Refusals): Report => {
  if (mode !== 'implement' || report.changes.length === 0) return report;
  l.rounds = [...new Set([...(l.rounds ?? []), report.summary])];
  return { ...report, summary: l.rounds.join('\n') };
};

/** What of a report could not be used: the fields its reader dropped, and a review's list that lost a finding. */
const faultsOf = (mode: Progress['mode'], report: Report): string => {
  const lost = mode === 'review' && report.findings.length > 0 ? reviewFindings(report) : ok(report.findings);
  return [faultsIn(report), lost.ok ? '' : `findings: ${lost.error}`].filter((fault) => fault !== '').join('; ');
};
/** The one ask a task makes for a field its report got wrong or left out; null where it has none, or has asked before. */
const askedAgain = async (o: TaskRunnerOptions, p: Progress, report: Report, l: Refusals): Promise<Next | null> => {
  const faults = [faultsOf(p.mode, report), (await untypedCommit(o, p, report)) === '' ? '' : TYPE_WANTED].filter((fault) => fault !== '').join('\n'), spent = faults === '' ? null : o.store.reportRetrySpent(p.taskId);
  if (spent?.ok !== true || spent.value) return null;
  const retry = reportAgain(faults);
  keepRefusals(o, p, l, { status: 'failed', grant: '' });
  grantRefusal(o, p, l, { reportRetried: true, sent: retry });
  l.faulty = report;
  return { retry };
};
/** The report a leg leaves: laid over the one it was asked to put right, which stands where the leg left none. A stop
 *  still ends the task. */
const overFirst = (o: TaskRunnerOptions, p: Progress, said: Result<Report, string>, l: Refusals): Result<Report, string> => {
  const first = l.faulty;
  l.faulty = undefined;
  if (first === undefined || (!said.ok && taskStopReason(o.store, p.taskId, p.stopRevision) !== '')) return said;
  return ok(said.ok ? mended(first, said.value) : first);
};

/** What a leg left, made ready for the verifier (lever 2b and lever 4): a report written from git when the worker
 *  committed but sent none (`salvage.ts`), and a conflict heard instead of graded (`conflict.ts`). `report` is what to verify, from `base` (`diff-base.ts`), by `checks` (`checks.ts
 *  taskChecks`); any other answer is the leg's outcome, or the next leg's input — a diff base or a checks commit git
 *  failed to read is the outcome, in git's words. */
export const readied = async (o: TaskRunnerOptions, p: Progress, leg: { readonly said: Result<Report, string>; readonly cwd: string; readonly base: Result<string, string>; readonly checks: Result<TaskChecks, string> }, l: Refusals): Promise<{ readonly report: Report; readonly base: string; readonly checks: TaskChecks } | Next> => {
  if (!leg.base.ok) return { outcome: leg.base };
  if (!leg.checks.ok) return { outcome: leg.checks };
  const first = l.faulty, said = overFirst(o, p, leg.said, l), report = await salvaged(said, { ...leg, base: leg.base.value });
  if (!report.ok) return { outcome: report };
  if (first !== undefined && said.ok) await retyped(o, p, first, said.value);
  const conflict = conflictOf(report.value);
  if (conflict !== '') return afterConflict(o, p, { conflict, sides: sidesOf(report.value) }, l);
  const again = said.ok ? await askedAgain(o, p, report.value, l) : null;
  if (again !== null) return again;
  return { report: headlined(p.mode, said, report.value), base: leg.base.value, checks: leg.checks.value };
};
