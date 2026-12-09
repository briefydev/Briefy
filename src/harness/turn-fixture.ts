// Test-only: one turn on a bus as the front runs it — what a subscriber that reads turns as they go by (the guess at
// your next line, the conversation ledger) is tested on. Its own file, as `fixture.ts` is at its 300-line cap.
import type { EventBus, Stamped, TurnKind } from '../core/events.js';

/** A decision noted by chat, with its allocated ledger id. */
export const notedDecision = (h: { readonly bus: Pick<EventBus, 'emit'> }, words: string, about = ''): number => {
  const event = h.bus.emit({ type: 'ledger.noted', kind: 'decision', words, about, turn: 1, from: 'chat', ref: '' });
  if (event === null) throw new Error('ledger note was dropped');
  return event.seq;
};

/** Its line, the answer, its end: the turn's start, stamped. */
export const answeredTurn = (bus: Pick<EventBus, 'emit'>, o: { readonly turnId: string; readonly kind: TurnKind; readonly input: string; readonly said: string }): Stamped => {
  const started = bus.emit({ type: 'turn.started', turnId: o.turnId, kind: o.kind, input: o.input });
  if (started === null) throw new Error('store closed: turn.started dropped');
  bus.emit({ type: 'turn.delta', turnId: o.turnId, text: o.said });
  bus.emit({ type: 'turn.done', turnId: o.turnId, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2 });
  return started;
};
