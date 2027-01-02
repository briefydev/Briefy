// **Which failures of a red check are not failures of the same check on the tree before the work.** One answer for
// every gate, read from two runs of one check. The first reading that can answer gives it, and none guesses what the
// output means from its words: the before-run passed, both runs named every failure they counted, or both printed the
// same whole output with the same exit status. Anything else is `unread`.
import { failedCasesOf, failedLines, lateAlone, lateSaid, loadedRunOf, unclocked } from './check-words.js';
import { notToldApart, SINCE_CUT, SINCE_DIFFERS, sinceExits } from './words.js';

/** What a run is read by: whether it passed, its exit status where it was kept, what it printed (a tail, where
 *  `failedCases` was read from all of it), and its whole output as one key, absent where the capture was cut. */
export type RedRun = { readonly ok: boolean; readonly exit?: number | null; readonly evidence: string; readonly digest?: string; readonly failedCases?: readonly string[] | null; readonly words?: string; readonly lead?: string };

/** The evidence that answered: `run`, the before-run passed; `names`, both runs named every failure; `words`, both
 *  printed the same. */
type SinceBy = 'run' | 'names' | 'words';
/** `new`: a failure the before-run lacks, by name where the run named them. `before`: nothing new; `short` where fewer
 *  tests ran than before or a count is not known, so the names alone do not show that nothing else broke. `unread`: both
 *  red, and not told apart. */
export type Since =
  | { readonly kind: 'new'; readonly new: readonly string[]; readonly old: readonly string[]; readonly by: SinceBy }
  | { readonly kind: 'before'; readonly old: readonly string[]; readonly by: SinceBy; readonly short?: true }
  | { readonly kind: 'unread'; readonly why: string; /** The last lines the before-run printed, to compare by eye. */ readonly then: string };
/** How many of the before-run's last lines an unread verdict keeps: as many as the refusal card shows. */
const THEN_LINES = 10;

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
  const unread = (why: string): Since => ({ kind: 'unread', why, then: failedLines(then, THEN_LINES).join('\n') });
  if (now.digest === undefined || then.digest === undefined) return unread(SINCE_CUT);
  if (now.digest !== then.digest) return unread(SINCE_DIFFERS);
  return now.exit === then.exit ? { kind: 'before', old: [], by: 'words' } : unread(sinceExits(now.exit, then.exit));
};

/** `now` read against `then`, the same check on the tree before the work; null where `now` passed. */
export const redSince = (now: RedRun, then: RedRun): Since | null => {
  if (now.ok) return null;
  if (then.ok) return { kind: 'new', new: casesOf(now) ?? [], old: [], by: 'run' };
  const [named, before] = [casesOf(now), casesOf(then)];
  return named !== null && before !== null ? byNames(named, before, { now: ranIn(now), then: ranIn(then) }) : byWords(now, then);
};

/** **What a failed round is compared on across rounds**: each red check's new failures by name, each with the key of
 *  all the run printed under it (`caseKeys`), so a count moved by failures that were there before is no other failure,
 *  and the same test failing another way is progress; where a new case's block is not known, the check's words with
 *  only the clock masked (`unclocked`). A check with nothing new known is left out: one not told apart from its red
 *  before, or one that only ran past its time.
 *  Whatever else changed is progress, never the same failure: a wrong "progress" costs one bounded round, a wrong
 *  "same" ends work that was moving. */
export const failureKey = (checks: readonly Keyed[], since: readonly Told[] = []): string =>
  checks.filter((c) => !c.ok && !aside(c, since)).map((c) => `${c.name}: ${newKey(c, since.find((s) => s.name === c.name)?.since) ?? unclocked(c.evidence)}`).join('\n');
type Keyed = { readonly name: string; readonly ok: boolean; readonly evidence: string; readonly caseKeys?: readonly (readonly [string, string])[]; readonly timedOut?: boolean; readonly failing?: readonly string[] };
type Told = { readonly name: string; readonly since: Since };
const unread = (c: Pick<Keyed, 'name'>, since: readonly Told[]): boolean => since.some((s) => s.name === c.name && s.since.kind === 'unread');
/** Nothing new is known of this red: not told apart from its red before, or only past its time. */
export const nothingKnown = (c: Keyed, since: readonly Told[]): boolean => !c.ok && (unread(c, since) || lateAlone(c));
const aside = nothingKnown;
const newKey = (c: Keyed, s: Since | undefined): string | null => {
  if (s?.kind !== 'new' || s.new.length === 0) return null;
  const keys = new Map(c.caseKeys ?? []);
  return s.new.every((name) => keys.has(name)) ? [...s.new].sort().map((name) => `${name} — ${keys.get(name) ?? ''}`).join('\n') : null;
};
/** The red checks not told apart from their red before the work, by name. */
export const unreadNames = (checks: readonly Keyed[], since: readonly Told[]): readonly string[] => checks.filter((c) => !c.ok && unread(c, since)).map((c) => c.name);
/** What is said of the reds of which nothing new is known (`recourse.ts worker`): those not told apart, then those only
 *  past their time, in `lateSaid`'s words. */
export const asideSaid = (checks: readonly Keyed[], since: readonly Told[]): string => {
  const late = checks.filter((c) => !c.ok && !unread(c, since) && lateAlone(c));
  return [notToldApart(unreadNames(checks, since)), ...(late.length === 0 ? [] : [lateSaid(late).text])].join('; ');
};
/** Nothing new is known of any red left: each not told apart from its red before or only past its time, one at least not told apart. */
export const nothingNew = (checks: readonly Keyed[], since: readonly Told[]): boolean => checks.some((c) => !c.ok && unread(c, since)) && checks.every((c) => c.ok || aside(c, since));
/** The checks with those of which nothing new is known after the rest, so the row that quotes the first red quotes a new failure. */
export const newFirst = <C extends Keyed>(checks: readonly C[], since: readonly Told[]): readonly C[] => [...checks.filter((c) => !aside(c, since)), ...checks.filter((c) => aside(c, since))];
