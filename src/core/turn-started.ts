// A turn's `turn.started`: one shape for the model's turns and the ones no model answers.
import type { Event } from './events.js';
import { shownNews } from './words.js';

type Started = Extract<Event, { type: 'turn.started' }>;

const typedOf = (t: { readonly kind: Started['kind']; readonly from?: string | undefined; readonly here?: boolean | undefined }): Pick<Started, 'typed'> => {
  if (t.here === true) return { typed: 'here' };
  return t.kind === 'event' || t.from !== undefined ? {} : { typed: 'window' };
};

/** The lines of news that are the model's alone (`words.ts FRONT_ONLY`) stay out of it, so out of every screen, phone and
 *  transcript; `from` says who sent the line where that is not the person's own composer, and `typed` that
 *  it was: no other sender's line joins a turn that is `here` (`harness/front-steer.ts`). */
export const startedOf = (t: Pick<Started, 'turnId' | 'kind' | 'input'> & { readonly from?: string | undefined; readonly here?: boolean | undefined; readonly launch?: Started['launch'] | undefined }): Started =>
  ({ type: 'turn.started', turnId: t.turnId, kind: t.kind, input: t.kind === 'event' ? shownNews(t.input) : t.input, ...(t.from === undefined ? {} : { from: t.from }), ...typedOf(t), ...(t.launch === undefined ? {} : { launch: t.launch }) });

/** A stop of the person's: the one abort that carries no reason. */
export const byStop = (signal: AbortSignal | undefined): { readonly stopped?: true } => (signal?.aborted === true && signal.reason instanceof DOMException ? { stopped: true } : {});
