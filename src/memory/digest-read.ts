// What the digest reads of the log: the newest lines, and how many decisions there are before any limit. A decision
// the supervisor made is only ever counted (`decision-count.ts`); an answered question, a merge and a lesson are rare,
// so those are read whole — the questions counted by the rule `^Z` withdraws by (`core/undo.ts`).
import type { Stamped } from '../core/events.js';
import { ok, valuesOf, type Result } from '../core/result.js';
import { standingDecisions, stillUndoable, UNDO_TAIL, UNDOABLE } from '../core/undo.js';
import type { Store } from './store.js';

const DECISIONS: readonly string[] = ['supervisor.decided', 'decision.made', 'decision.reversed'];
const EVERY = Number.MAX_SAFE_INTEGER;

type Reads = Pick<Store, 'recent' | 'decidedCount' | 'parksWaiting'>;
/** A kind of line other than a decision, as the count names it when older ones were left out. */
type Kind = 'merges' | 'lessons' | 'PR steps';

/** The newest lines, oldest first: decisions and merges Briefy made by itself, newest first by time, lessons noted
 *  while nobody was asked filling what is left, and the newest PR steps in a window of their own, so a busy hour of
 *  allowed acts never hides a thing done in the user's name. Then the kinds older lines of which were left out, the
 *  decisions that stand, the withdrawals, every decision line there is, and the parks still waiting. */
export type DigestRead = {
  readonly window: readonly Stamped[]; readonly cut: readonly Kind[];
  readonly decided: number; readonly withdrawn: number; readonly decisions: number; readonly waiting: readonly Stamped[];
  /** What `^Z` would still take back, by seq, off the same tail it reads: a line outside it is not marked. */
  readonly undoable: ReadonlySet<number>;
};

const bySeq = (a: Stamped, b: Stamped): number => a.seq - b.seq;
/** The newest `n` of `all`, oldest first. */
const newest = (all: readonly Stamped[], n: number): readonly Stamped[] => (n <= 0 ? [] : [...all].sort(bySeq).slice(-n));

/** The lines and which kinds were cut, each kind read as it needs: decisions to the limit, merges and lessons whole and
 *  kept to those that make a line, PR steps one past the limit. */
const linesOf = (store: Reads, repo: string, shown: number): Result<Pick<DigestRead, 'window' | 'cut'>, Error> => {
  const decisions = store.recent(DECISIONS, shown, repo), merged = store.recent(['task.merged'], EVERY, repo), noted = store.recent(['feedback.proposed'], EVERY, repo), steps = store.recent(['task.alert'], shown + 1, repo, { kind: 'pr' });
  for (const read of [decisions, merged, noted, steps]) if (!read.ok) return read;
  const auto = valuesOf(merged).filter((e) => e.type === 'task.merged' && e.auto), quiet = valuesOf(noted).filter((e) => e.type === 'feedback.proposed' && !e.asked);
  const first = newest([...valuesOf(decisions), ...auto], shown), lessons = newest(quiet, shown - first.length), pr = newest(valuesOf(steps), shown);
  const kept = new Set(first.map((e) => e.seq));
  const cut: readonly (readonly [Kind, boolean])[] = [['merges', auto.some((e) => !kept.has(e.seq))], ['lessons', quiet.length > lessons.length], ['PR steps', valuesOf(steps).length > pr.length]];
  return ok({ window: [...first, ...lessons, ...pr].sort(bySeq), cut: cut.flatMap(([kind, was]) => (was ? [kind] : [])) });
};

/** How many decisions stand and how many lines of decisions there are, with the parks still waiting on their lift. */
const countsOf = (store: Reads, repo: string, now: number): Result<Pick<DigestRead, 'decided' | 'withdrawn' | 'decisions' | 'waiting'>, Error> => {
  const counted = store.decidedCount(repo);
  if (!counted.ok) return counted;
  const answered = store.recent(['decision.made', 'decision.reversed'], EVERY, repo);
  if (!answered.ok) return answered;
  const waiting = store.parksWaiting(repo, now);
  if (!waiting.ok) return waiting;
  return ok({
    decided: counted.value.other + standingDecisions(answered.value).length,
    withdrawn: answered.value.filter((e) => e.type === 'decision.reversed').length,
    decisions: counted.value.parked + counted.value.other + answered.value.length,
    waiting: waiting.value,
  });
};

export const digestRead = (store: Reads, repo: string, o: { readonly shown: number; readonly now: number }): Result<DigestRead, Error> => {
  const lines = linesOf(store, repo, o.shown);
  if (!lines.ok) return lines;
  const counts = countsOf(store, repo, o.now);
  if (!counts.ok) return counts;
  const undo = store.recent(UNDOABLE, UNDO_TAIL, repo);
  return undo.ok ? ok({ ...lines.value, ...counts.value, undoable: stillUndoable(undo.value) }) : undo;
};
