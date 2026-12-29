// What a goal that ends unfinished may already have done to the site, each act by what its receipt says: whoever goes on
// from there reads it before asking again, or a message goes out twice.
import type { Receipt } from './hands.js';
import { stepSaid, type PlanStep } from './plan.js';

/** `expected`: seen on the page. `changed`: the page changed after it. `unknown`: it may have happened. */
export type Took = { readonly what: string; readonly seen: 'expected' | 'changed' | 'unknown' };

/** Steps that put something of the user's in: said by where, never by what. */
const FILLS: ReadonlySet<PlanStep['step']> = new Set(['select', 'paste', 'keys', 'code']);
/** By its name alone where it has one: a ref means nothing to another goal. */
const named = (s: PlanStep): PlanStep => ('ref' in s && 'name' in s && s.name !== undefined ? { ...s, ref: undefined } : s);
const whatOf = (s: PlanStep): string => (FILLS.has(s.step) ? [s.step, 'name' in s && s.name !== undefined ? `"${s.name}"` : 'ref' in s ? s.ref : undefined].filter((x) => x !== undefined).join(' ') : stepSaid(named(s)));

/** A press after which nothing changed may still have been taken by the site. */
const seenOf = (r: Receipt): Took['seen'] | null => {
  if (r.outcome === 'failed' || r.outcome === 'held') return null;
  return r.outcome === 'expected' || r.outcome === 'changed' ? r.outcome : 'unknown';
};

/** `flying`: sent, and never answered. */
export const tookOf = (made: readonly { readonly r: Receipt; readonly named: PlanStep }[], flying: readonly PlanStep[]): readonly Took[] => [
  ...made.flatMap(({ r, named }) => { const seen = seenOf(r); return seen === null ? [] : [{ what: whatOf(named), seen }]; }),
  ...flying.map((s) => ({ what: whatOf(s), seen: 'unknown' as const })),
];
