// A row asked outside its conversation (`answers.ts`), for tests: its door answers as told and counts its closes.
import { offlineCandidate } from './offline.js';
import { EMPTY_USAGE, type ChatRequest, type Provider, type StreamEvent } from './types.js';
import type { Candidate } from './index.js';

/** The events a door says for a reply of `text`. */
export const replying = (text: string): readonly StreamEvent[] => [{ type: 'delta', text }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }];

/** A row whose door says `events`, and what it was asked, and whether it was closed after. */
export const askedRow = (id: string, events: readonly StreamEvent[]): { readonly c: Candidate; readonly asked: ChatRequest[]; readonly closed: () => number } => {
  const asked: ChatRequest[] = [];
  let closed = 0;
  const provider: Provider = {
    id: 'openai', toolMode: 'dispatch', keepsHistory: false,
    close: () => { closed += 1; return Promise.resolve(); },
    async *stream(req) { asked.push(req); await Promise.resolve(); yield* events; },
  };
  return { c: { ...offlineCandidate(), id, model: 'm', open: () => provider, sealed: () => provider }, asked, closed: () => closed };
};
