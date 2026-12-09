// **Which task a fix answers to**, for any rows that carry an id, a mode and what they review: the daemon's task rows
// (`harness/fix-line.ts fixesWhat`), and a take, which reads the drafts of a task and of the fixes filed against it for
// the one whose completion checked the commit that landed (`harness/kept-saved.ts saveFinal`).
import { asMode } from './intent.js';

type Fixable = { readonly id: string; readonly mode: string; readonly reviewOf: string | null };

/** The task a fix answers to, each row found by `of`, or null for a row that is not a fix. A fix filed after a session
 *  review points at the review's row; one filed after a one-call review points at the reviewed task itself. */
export const rootOf = <R extends Fixable>(of: (id: string) => R | undefined, fix: R): R | null => {
  if (fix.reviewOf === null || asMode(fix.mode) !== 'implement') return null;
  const seen = new Set([fix.id]);
  let id: string | null = fix.reviewOf;
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const at = of(id);
    if (at === undefined) return null;
    if (asMode(at.mode) !== 'review' && at.reviewOf === null) return at;
    id = at.reviewOf;
  }
  return null;
};

/** The ids of every fix filed against a task, in the rows' order. */
export const fixIdsOf = (rows: readonly Fixable[], id: string): readonly string[] => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return rows.filter((r) => rootOf((x) => byId.get(x), r)?.id === id).map((r) => r.id);
};
