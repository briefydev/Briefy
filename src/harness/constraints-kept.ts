// **The owner's file rules, held to the change itself** (2026-11-16). A Constraint that forbids a file was checked only
// against the worker's `Files:` plan, written in its first reply before it had read any code — so it guessed — and
// never against what its commits changed. A worker that planned `src/a.ts` and edited a forbidden `src/x.ts` passed;
// only a reviewer, where one ran, was told the Constraints, and the bench's runner door ran none. Now the builder's
// own commits are read against the same rules, through the one parser the plan gate reads them by (`spec-paths.ts`).
// A file a rule forbids refuses the report, naming the file and the rule; the next leg can undo that change, or say a
// conflict where the task cannot be done without it. A rule naming a file the repo holds twice cannot say which is
// meant, so that is said, never refused.
import { AMBIGUOUS, fileRules, forbiddenFile, pathsAt } from './spec-paths.js';
import type { Check } from './verify.js';

export const CONSTRAINTS = 'constraints';

type Kept = {
  readonly cwd: string;
  readonly base: string;
  /** The task's brief: its Constraint and Scope lines are the owner's file rules. */
  readonly brief: string;
  /** Every path the builder's own commits touched, a renamed file under both names; read only where a rule exists. */
  readonly touched: () => Promise<readonly string[] | null>;
};

/** The rules against the change: none where the brief has no file rule, a refusal for each forbidden file, and a
 *  warning for a rule that cannot be resolved. A change that cannot be read is said, never taken for a clean one. */
export const constraintsKept = async (o: Kept): Promise<readonly Check[]> => {
  const rules = fileRules(o.brief);
  if (rules.length === 0) return [];
  const touched = await o.touched();
  if (touched === null) return [{ name: CONSTRAINTS, ok: false, evidence: 'could not read what the change touched, to hold it to the task’s file rules' }];
  const known = (await pathsAt(o.cwd, o.base)) ?? new Set<string>();
  const said = touched.map((file) => ({ file, why: forbiddenFile(file, rules, known) }));
  const forbidden = said.filter((s) => s.why !== undefined && !s.why.startsWith(AMBIGUOUS));
  const unclear = said.flatMap((s) => (s.why?.startsWith(AMBIGUOUS) === true ? [s.why] : []));
  if (forbidden.length > 0) return [{ name: CONSTRAINTS, ok: false, evidence: `the change touches ${forbidden.map((s) => `${s.file}, which a Constraint forbids: ${s.why ?? ''}`).join('; ')} — undo that change, or report a conflict if the task cannot be done without it` }];
  if (unclear.length > 0) return [{ name: CONSTRAINTS, ok: true, warning: true, evidence: `warning: ${[...new Set(unclear)].join(' ')}` }];
  return [{ name: CONSTRAINTS, ok: true, evidence: `${String(touched.length)} touched file${touched.length === 1 ? '' : 's'} inside the task’s file rules` }];
};
