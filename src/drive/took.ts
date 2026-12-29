// What a goal that ends unfinished may already have done to the site, each act by what its receipt says: whoever goes on
// from there reads it before asking again, or a message goes out twice.
import type { Receipt } from './hands.js';
import { stepSaid, type PlanStep } from './plan.js';
import { isPress } from './simulate.js';

/** `expected`: seen on the page. `changed`: the page changed after it. `unknown`: it may have happened. `tried`: it left
 *  nothing on the site, and the goal was not reached by it; `what` says how it answered. */
export type Took = { readonly what: string; readonly seen: 'expected' | 'changed' | 'unknown' | 'tried' };

/** Steps that put something of the user's in: said by where, never by what. */
const FILLS: ReadonlySet<PlanStep['step']> = new Set(['select', 'paste', 'keys', 'code']);
/** By its name alone where it has one: a ref means nothing to another goal. */
const named = (s: PlanStep): PlanStep => ('ref' in s && 'name' in s && s.name !== undefined ? { ...s, ref: undefined } : s);
const whatOf = (s: PlanStep): string => (FILLS.has(s.step) ? [s.step, 'name' in s && s.name !== undefined ? `"${s.name}"` : 'ref' in s ? s.ref : undefined].filter((x) => x !== undefined).join(' ') : stepSaid(named(s)));

/** A press after which nothing changed may still have been taken by the site. */
const seenOf = (r: Receipt): Exclude<Took['seen'], 'tried'> | null => {
  if (noAnswer(r)) return null;
  return r.outcome === 'expected' || r.outcome === 'changed' ? r.outcome : 'unknown';
};

const noAnswer = (r: Receipt): boolean => r.outcome === 'failed' || r.outcome === 'held';

/** `flying`: sent, and never answered. */
export const tookOf = (made: readonly { readonly r: Receipt; readonly named: PlanStep }[], flying: readonly PlanStep[]): readonly Took[] => [
  ...made.flatMap(({ r, named }) => { const seen = seenOf(r); return seen === null ? [] : [{ what: whatOf(named), seen }]; }),
  ...flying.map((s) => ({ what: whatOf(s), seen: 'unknown' as const })),
];

type Act = { readonly r: Receipt; readonly named: PlanStep; readonly changes: boolean };
const CAME: Readonly<Record<Exclude<Receipt['outcome'], 'held'>, string>> = { expected: 'and it did', 'not as expected': 'and it did not', changed: 'the page changed', 'nothing changed': 'nothing changed', failed: 'it could not be made', unknown: 'no answer came' };
/** How a press answered, with the text it was expected to bring or to take away. */
const cameOf = ({ outcome, step }: Receipt): string | null => {
  if (outcome === 'held') return null;
  const waited = [step.expect === undefined ? '' : `for "${step.expect}" to come`, step.gone === undefined ? '' : `for "${step.gone}" to go`].filter((x) => x !== '');
  return `${waited.length === 0 ? '' : `waited ${waited.join(' and ')}, `}${CAME[outcome]}`;
};
const FIELDS: ReadonlySet<PlanStep['step']> = new Set(['type', 'select', 'paste']);

/** What a goal that was not reached tried on the way, one line for each different press, with the fields filled in before
 *  it. A press that may have changed the site is told by `tookOf`. */
export const triedOf = (made: readonly Act[]): readonly Took[] => {
  const lines = new Set<string>();
  let filled: string[] = [];
  for (const { r, named, changes } of made) {
    if (FIELDS.has(named.step) && !noAnswer(r)) filled.push(whatOf(named));
    const came = cameOf(r);
    if (!isPress(named) || came === null) continue;
    if (!changes) lines.add(`${[...filled, whatOf(named)].join(', ')}: ${came}`);
    filled = [];
  }
  return [...lines].map((what) => ({ what, seen: 'tried' as const }));
};
