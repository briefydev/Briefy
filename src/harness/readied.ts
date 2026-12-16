// What a worker's leg left, made ready for the verifier: a report written from git when it sent none, a conflict heard
// instead of graded, and a summary held to a headline.
import type { Result } from '../core/result.js';
import { cutToHeadline, type Report } from '../workers/report.js';
import type { TaskChecks } from './checks.js';
import { afterConflict, conflictOf, sidesOf } from './conflict.js';
import type { Progress, TaskRunnerOptions } from './legs.js';
import type { Next, Refusals } from './recourse.js';
import { salvaged } from './salvage.js';

/** **A summary is a headline** (the owner, 2026-10-15): one written longer is cut to its first line here and the whole of it
 *  kept in `notes`, never sent back for a rewrite. A report written from git (`salvage.ts`) and a review's are taken as
 *  they are. */
const headlined = (mode: Progress['mode'], said: Result<Report, string>, report: Report): Report => (mode === 'review' || !said.ok ? report : cutToHeadline(report));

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
  if (conflict !== '') return afterConflict(o, p, { conflict, sides: sidesOf(report.value) }, l);
  return { report: headlined(p.mode, leg.said, report.value), base: leg.base.value, checks: leg.checks.value };
};
