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
export type SinceBy = 'run' | 'names' | 'words';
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
  checks.filter((c) => !c.ok && !nothingKnown(c, since)).map((c) => `${c.name}: ${newKey(c, since.find((s) => s.name === c.name)?.since) ?? unclocked(c.evidence)}`).join('\n');
type Keyed = { readonly name: string; readonly ok: boolean; readonly evidence: string; readonly caseKeys?: readonly (readonly [string, string])[]; readonly timedOut?: boolean; readonly failing?: readonly string[] };
type Told = { readonly name: string; readonly since: Since };
const unread = (c: Pick<Keyed, 'name'>, since: readonly Told[]): boolean => since.some((s) => s.name === c.name && s.since.kind === 'unread');
/** Nothing new is known of this red: not told apart from its red before, or only past its time. */
export const nothingKnown = (c: Keyed, since: readonly Told[]): boolean => !c.ok && (unread(c, since) || lateAlone(c));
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
export const nothingNew = (checks: readonly Keyed[], since: readonly Told[]): boolean => checks.some((c) => !c.ok && unread(c, since)) && checks.every((c) => c.ok || nothingKnown(c, since));
/** The checks with those of which nothing new is known after the rest, so the row that quotes the first red quotes a new failure. */
export const newFirst = <C extends Keyed>(checks: readonly C[], since: readonly Told[]): readonly C[] => [...checks.filter((c) => !nothingKnown(c, since)), ...checks.filter((c) => nothingKnown(c, since))];

/** **Where a round placed each red check** (`task.placed`), by the name its `task.verified` row has: `new`, `before`
 *  (`apart` where it was set apart from the worker), `unread`, `late` where it only ran past its time and was not read on
 *  the starting commit, `none` where no verdict was made (no starting-commit run, or other packages). */
export type Placed = { readonly name: string; readonly since: 'new' | 'before' | 'unread' | 'late' | 'none'; readonly by?: SinceBy; readonly apart?: true };
type Placing = Keyed & { readonly speaksFor?: readonly string[] };
type Base = { readonly red: readonly { readonly name: string; readonly by?: SinceBy }[]; readonly since: readonly Told[] };
/** The weakest evidence first: a row of several `before` checks is as good as its weakest. */
const WEAKEST: readonly SinceBy[] = ['words', 'run', 'names'];
const placedOne = (c: Placing, base: Base, apart: readonly string[]): Placed => {
  const before = base.red.find((r) => r.name === c.name), told = base.since.find((s) => s.name === c.name)?.since;
  if (before !== undefined) return { name: c.name, since: 'before', ...(before.by === undefined ? {} : { by: before.by }), ...(apart.includes(c.name) ? { apart: true } : {}) };
  if (told !== undefined) return told.kind === 'new' ? { name: c.name, since: 'new', by: told.by } : { name: c.name, since: told.kind === 'unread' ? 'unread' : 'before' };
  return { name: c.name, since: lateAlone(c) ? 'late' : 'none' };
};
/** A row that speaks for the task's own checks is placed as they are: new where one is, else unplaced where one is, else
 *  before where all are (by the weakest evidence), late where all are, else not told apart. */
const joined = (name: string, each: readonly Placed[]): Placed => {
  const first = each.find((p) => p.since === 'new') ?? each.find((p) => p.since === 'none');
  if (first !== undefined) return { ...first, name };
  const by = WEAKEST.find((b) => each.some((p) => p.by === b)), all = (since: Placed['since']): boolean => each.length > 0 && each.every((p) => p.since === since);
  if (all('before')) return { name, since: 'before', ...(by === undefined ? {} : { by }), ...(each.every((p) => p.apart === true) ? { apart: true } : {}) };
  return { name, since: all('late') ? 'late' : each.length === 0 ? 'none' : 'unread' };
};
/** Each red check of a round, placed against the starting commit's run (`recourse.ts answered`). */
export const placed = (checks: readonly Placing[], own: readonly Placing[], base: Base, apart: readonly string[]): Placed[] =>
  checks.filter((c) => !c.ok).map((c) => (c.speaksFor === undefined ? placedOne(c, base, apart) : joined(c.name, c.speaksFor.map((n) => placedOne(own.find((o) => o.name === n) ?? { name: n, ok: false, evidence: '' }, base, apart)))));
