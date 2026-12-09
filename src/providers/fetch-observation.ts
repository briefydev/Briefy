// The selected SDK transport is forwarded unchanged. A fetch count is not a universal network-attempt count.
import type { StreamEvent } from './types.js';

export type FetchTransport = (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>;
/** **How often each SDK sends a request again by itself**, given to both clients as they are made: their own default
 *  (`@anthropic-ai/sdk` 1.8.0 `client.js`: `options.maxRetries ?? 2`; `openai` 7.57.0 `client.js`: `value >= 0 ? value : 2`),
 *  named so that a call cut off before its tries were counted is held for every one it may have made
 *  (`harness/spend-reservations.ts`), and a later SDK cannot change the count unseen. */
export const SDK_RETRIES = 2;
/** `retries`: the fetches after the first, each one more try of the same request; none where a redirect made a fetch
 *  that was no try. */
export const observeFetch = (transport: FetchTransport): { readonly fetch: FetchTransport; readonly coverage: () => 'single-observed-fetch' | null; readonly retries: () => number } => {
  let calls = 0, redirected = false;
  return {
    fetch: async (...args) => { calls += 1; const response = await transport(...args); redirected ||= response.redirected; return response; },
    coverage: () => calls === 1 && !redirected ? 'single-observed-fetch' : null,
    retries: () => redirected ? 0 : Math.max(0, calls - 1),
  };
};

/** **A stream's terminal usage, said with what its fetch proves**: one observed fetch, never retried or redirected, is
 *  `single-observed-fetch` coverage, which a raw route's claim settles on (`harness/spend-reservations.ts`); any other is
 *  incomplete, and says how often the request was sent again where that is all that happened. `terminal` reads an event's usage observation, its terminal one where it ends the call. */
export async function* withCoverage(events: AsyncIterable<StreamEvent>, observed: Pick<ReturnType<typeof observeFetch>, 'coverage' | 'retries'>, terminal: (event: StreamEvent) => StreamEvent['usageObservation']): AsyncGenerator<StreamEvent> {
  for await (const event of events) {
    const observation = terminal(event);
    if (observation?.terminal !== true) { yield event; continue; }
    const coverage = observed.coverage();
    const uncovered = { incompleteReason: 'SDK transport retried or redirected; aggregate usage is unknown', ...(observed.retries() === 0 ? {} : { retries: observed.retries() }) };
    yield { ...event, usageObservation: { ...observation, ...(coverage === null ? uncovered : { coverage }) } };
  }
}
