// **Which failures of a red check are not failures of the same check on the tree before the work.** One answer for
// every gate, read from two runs of one check. The first reading that can answer gives it, and none guesses what the
// output means from its words: the before-run passed, both runs named every failure they counted, or both printed the
// same whole output with the same exit status. Anything else is `unread`.
import { failedCasesOf, loadedRunOf } from './check-words.js';
import { SINCE_CUT, SINCE_DIFFERS, sinceExits } from './words.js';

/** What a run is read by: whether it passed, its exit status where it was kept, what it printed (a tail, where
 *  `failedCases` was read from all of it), and its whole output as one key, absent where the capture was cut. */
export type RedRun = { readonly ok: boolean; readonly exit?: number | null; readonly evidence: string; readonly digest?: string; readonly failedCases?: readonly string[] | null };

/** The evidence that answered: `run`, the before-run passed; `names`, both runs named every failure; `words`, both
 *  printed the same. */
type SinceBy = 'run' | 'names' | 'words';
/** `new`: a failure the before-run lacks, by name where the run named them. `before`: nothing new; `short` where fewer
 *  tests ran than before or a count is not known, so the names alone do not show that nothing else broke. `unread`: both
 *  red, and not told apart. */
export type Since =
  | { readonly kind: 'new'; readonly new: readonly string[]; readonly old: readonly string[]; readonly by: SinceBy }
  | { readonly kind: 'before'; readonly old: readonly string[]; readonly by: SinceBy; readonly short?: true }
  | { readonly kind: 'unread'; readonly why: string };

/** The cases a run failed, by full name; null where it counted none or named fewer than it counted. */
const casesOf = (r: RedRun): readonly string[] | null => {
  const failed = loadedRunOf(r.evidence)?.failed ?? 0, cases = r.failedCases === undefined ? failedCasesOf(r.evidence) : r.failedCases;
  return failed > 0 && cases !== null && cases.length >= failed ? cases : null;
};
const ranIn = (r: RedRun): number | null => {
  const n = loadedRunOf(r.evidence);
  return n === null ? null : n.passed + n.failed;
};

const byNames = (now: readonly string[], then: readonly string[], ran: { readonly now: number | null; readonly then: number | null }): Since => {
  const fresh = now.filter((c) => !then.includes(c)), old = now.filter((c) => then.includes(c));
  if (fresh.length > 0) return { kind: 'new', new: fresh, old, by: 'names' };
  return { kind: 'before', old, by: 'names', ...(ran.now === null || ran.then === null || ran.now < ran.then ? { short: true as const } : {}) };
};

const byWords = (now: RedRun, then: RedRun): Since => {
  if (now.digest === undefined || then.digest === undefined) return { kind: 'unread', why: SINCE_CUT };
  if (now.digest !== then.digest) return { kind: 'unread', why: SINCE_DIFFERS };
  return now.exit === then.exit ? { kind: 'before', old: [], by: 'words' } : { kind: 'unread', why: sinceExits(now.exit, then.exit) };
};

/** `now` read against `then`, the same check on the tree before the work; null where `now` passed. */
export const redSince = (now: RedRun, then: RedRun): Since | null => {
  if (now.ok) return null;
  if (then.ok) return { kind: 'new', new: casesOf(now) ?? [], old: [], by: 'run' };
  const [named, before] = [casesOf(now), casesOf(then)];
  return named !== null && before !== null ? byNames(named, before, { now: ranIn(now), then: ranIn(then) }) : byWords(now, then);
};
