// The guard (M16 16.2a), built before the thing it guards. A supervisor that rewrites the ask is the most
// dangerous part of this system: if it frames wrong, the worker does the wrong thing *correctly*, and the
// verifier, the reviewer and the repo's own tests all go green around a result nobody asked for. There is no
// gate downstream that can catch it, because every downstream gate is measuring against the rewritten ask.
//
// So the rule is asymmetric and absolute: a rewrite may **add** and may never **subtract**. It may add
// acceptance criteria, a role, the files it thinks are involved. It may not drop a constraint the developer
// typed — not by rephrasing it, not by deciding it is redundant, not by accident.
//
// This is not only about the model call in 16.2. Every place one brief is derived from another is a rewrite:
// the review's fix task, the goal's conflict-resolution task. Those exist today, and they subtract today.
import type { Intent } from './intent.js';

/** What a rewrite did to an ask. `restored` is the guard actually biting — clauses the rewrite lost, put back. */
export type Guarded = {
  readonly intent: Intent;
  readonly added: readonly string[];
  readonly restored: readonly string[];
  /** Did the rewrite change anything a developer would want to see? The ack shows the rewrite only when true.
   *  `restored` being non-empty is the guard biting — the signal 16.2's framing call will need when it lands,
   *  since a rewriter that keeps losing the same clause is a bug in the rewriter, not a fact about the clause. */
  readonly changed: boolean;
};

/** Two clauses say the same thing when their words do — same words, **in the same order**, ignoring case and
 *  punctuation. The first cut sorted the words, and an R20 review showed what that costs: `only touch src, never
 *  tests` and `only touch tests, never src` became the same key, so a rewrite that *inverted* a constraint was
 *  recorded as having kept it. `keep the old API and remove the new one` collided with its own opposite.
 *
 *  The docstring's promise is that the failure mode runs one way — restoring a clause that was already there in
 *  other words, never accepting that one went missing — and sorting made precisely the forbidden direction
 *  possible. Order is meaning in a constraint. */
const key = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/gu, ' ')
    .split(/\s+/u)
    .filter((w) => w !== '')
    .join(' ');

const has = (list: readonly string[], clause: string): boolean => {
  const k = key(clause);
  return list.some((c) => key(c) === k);
};

/** Everything in `must` that `list` does not already say, in the order it was typed. */
const missing = (list: readonly string[], must: readonly string[]): readonly string[] => must.filter((m) => !has(list, m));

/** Everything `list` says that `was` did not: what the rewrite contributed. */
const gained = (list: readonly string[], was: readonly string[]): readonly string[] => list.filter((c) => !has(was, c));

/** Hold a rewrite to the original ask. The result is the rewrite *plus* anything it dropped, so the caller can
 *  use it without checking; `restored` says whether that mattered, and is worth surfacing when it is non-empty —
 *  a rewrite that keeps losing the same clause is a bug in the rewriter, not a fact about the clause. */
export const guarded = (original: Intent, framed: Intent): Guarded => {
  const restoredConstraints = missing(framed.constraints, original.constraints);
  const restoredDone = missing(framed.doneWhen, original.doneWhen);
  const intent: Intent = {
    // The task line may be rewritten freely — that is the whole point of framing — but it may not become empty.
    task: framed.task.trim() === '' ? original.task : framed.task,
    constraints: [...framed.constraints, ...restoredConstraints],
    doneWhen: [...framed.doneWhen, ...restoredDone],
    mode: framed.mode,
  };
  const added = [...gained(framed.constraints, original.constraints), ...gained(framed.doneWhen, original.doneWhen)];
  const restored = [...restoredConstraints, ...restoredDone];
  return { intent, added, restored, changed: added.length > 0 || restored.length > 0 || key(intent.task) !== key(original.task) };
};
