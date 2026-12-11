// **The owner's file rules, held to the change itself** (2026-11-16). A Constraint that forbids a file was checked only
// against the worker's `Files:` plan, written in its first reply before it had read any code — so it guessed — and
// never against what its commits changed. A worker that planned `src/a.ts` and edited a forbidden `src/x.ts` passed;
// only a reviewer, where one ran, was told the Constraints, and the bench's runner door ran none. Now the builder's
// own commits are read against the same rules, through the one parser the plan gate reads them by (`spec-paths.ts`).
// A file a rule seems to forbid is a note on the verdict, naming the file and the rule, never a refusal (2026-12-11:
// live, "Change only md2slides/ and the md2slides part of the top-level README" refused the README edit it allowed,
// twice, and the task failed). A change that cannot be read is said too, never taken for a clean one.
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

const noted = (notes: readonly string[]): Check => ({ name: CONSTRAINTS, ok: true, warning: true, evidence: `warning: ${[...new Set(notes)].join(' ')}` });

/** The rules against the change: none where the brief has no file rule, else a pass, with a note for each file a rule
 *  seems to forbid, each rule that cannot be resolved, or a change that cannot be read. */
export const constraintsKept = async (o: Kept): Promise<readonly Check[]> => {
  const rules = fileRules(o.brief);
  if (rules.length === 0) return [];
  const touched = await o.touched();
  if (touched === null) return [noted(['could not read what the change touched, to hold it to the task’s file rules.'])];
  const known = (await pathsAt(o.cwd, o.base)) ?? new Set<string>();
  const notes = touched.flatMap((file) => [forbiddenFile(file, rules, known)].flatMap((why) => (why === undefined ? [] : [why.startsWith(AMBIGUOUS) ? why : `the change touches ${file}, which a Constraint may forbid: ${why}.`])));
  if (notes.length > 0) return [noted(notes)];
  return [{ name: CONSTRAINTS, ok: true, evidence: `${String(touched.length)} touched file${touched.length === 1 ? '' : 's'} inside the task’s file rules` }];
};
