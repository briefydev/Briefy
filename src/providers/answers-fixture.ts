// A row asked outside its conversation (`answers.ts`), for tests: its door answers as told and counts its closes.
import { offlineCandidate } from './offline.js';
import { EMPTY_USAGE, type ChatRequest, type Provider, type StreamEvent } from './types.js';
import type { Candidate } from './index.js';

/** The events a door says for a reply of `text`. */
export const replying = (text: string): readonly StreamEvent[] => [{ type: 'delta', text }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }];

/** A row whose door says `events` once `heard` settles, and what it was asked, on which signal, and whether it was
 *  closed after. */
export const askedRow = (id: string, events: readonly StreamEvent[], heard: Promise<void> = Promise.resolve()): { readonly c: Candidate; readonly asked: ChatRequest[]; readonly signals: AbortSignal[]; readonly closed: () => number } => {
  const asked: ChatRequest[] = [], signals: AbortSignal[] = [];
  let closed = 0;
  const provider: Provider = {
    id: 'openai', toolMode: 'dispatch', keepsHistory: false,
    close: () => { closed += 1; return Promise.resolve(); },
    async *stream(req, signal) { asked.push(req); if (signal !== undefined) signals.push(signal); await heard; yield* events; },
  };
  return { c: { ...offlineCandidate(), id, model: 'm', open: () => provider, sealed: () => provider }, asked, signals, closed: () => closed };
};
