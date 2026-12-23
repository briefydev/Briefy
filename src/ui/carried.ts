// **What a restart kept, in one line** (Part B of the owner's 2026-10-17 goal): nothing told the owner a thread was
// restarted or what it kept. Split from `state.ts` for size (R6).
import type { Stamped } from '../core/events.js';
import { plural } from '../core/words.js';
import { kOf } from './paint/units.js';

type Restarted = Pick<Extract<Stamped, { type: 'front.restarted' }>, 'held' | 'carried' | 'whole' | 'letGo' | 'lost' | 'decisions' | 'facts' | 'asks'>;

/** The open ledger by kind, where it held any, then the turns: "carried the last 9 turns whole, 3 before them in words". */
export const carriedLine = (e: Restarted): string => {
  const ledger = ([[e.decisions, 'decision'], [e.facts, 'fact'], [e.asks, 'open ask']] as const).flatMap(([n, word]) => (n === 0 ? [] : [plural(n, word)]));
  const whole = e.whole ?? 0, last = (n: number): string => (n === 1 ? 'the last turn' : `the last ${String(n)} turns`);
  const turns = [...(whole === 0 ? [] : [`${last(whole)} whole`]), ...(e.carried === 0 ? [] : [whole === 0 ? last(e.carried) : `${String(e.carried)} before ${whole === 1 ? 'it' : 'them'} in words`])];
  const kept = [...ledger, ...turns];
  const old = e.lost === true ? 'the saved conversation could not be opened' : `the old one held ${kOf(e.held)}`;
  return `new thread · ${old} · carried ${kept.length === 0 ? 'nothing' : kept.join(', ')}${e.letGo === true ? ' · older tool outputs were let go before that' : ''}`;
};
