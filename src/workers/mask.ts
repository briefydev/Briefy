// **Old tool output, masked** (task row 32, lever 3). On the owner's store the workers read about 60 tokens for every
// one they wrote, and a three-line fix on E162 moved 852k. Most of what a long session re-reads is tool output it
// has already acted on. "The Complexity Trap" (Lindenbauer et al., NeurIPS 2025 DL4Code) measured the plain answer on
// SWE-bench Verified: replace every observation but the newest M = 10 with a placeholder, and cost halves while the
// solve rate matches LLM summarisation. This is that, for Briefy's own loop (`raw.ts`), where the history is ours.
//
// **In steps, for the cache.** A window that slides every round changes the prompt at the oldest kept output each
// round, so nothing after it is a cache hit again. The cut moves only when 2·M outputs stand unmasked, back to M: the
// prompt then holds still for M rounds at a time. The model's own words and calls are never touched.
//
// **On the vendor's side where it can** (task row 52). A path whose API clears old tool results itself is sent the
// history whole and told how many to clear: an output edited on our side voids every thinking block the model
// sealed after it — the Messages API refuses such a request on accounts made since 2026-08-31 — and the API's own
// clearing voids nothing (its context-editing and preserved-thinking docs, read 2026-10-03). Every other path is
// shown the outputs masked here, in the same steps.
import type { ChatMessage, ChatRequest, Provider } from '../providers/types.js';

export const MASKED = '[older tool output omitted — run the tool again if you need it]';

/** How many of the oldest tool outputs a history of `n` masks: whole steps of `keep`, leaving between keep and
 *  2·keep − 1 of them whole. */
export const maskedCount = (n: number, keep: number): number => Math.max(0, Math.floor(n / keep) - 1) * keep;

const hiddenIn = (history: readonly ChatMessage[], keep: number): number => maskedCount(history.filter((m) => m.role === 'tool').length, keep);

/** The history as the model is shown it: every tool output but the newest few replaced by `MASKED`. The history
 *  itself is left whole — a report or a checkpoint reads what really happened. */
export const masked = (history: readonly ChatMessage[], keep: number): readonly ChatMessage[] => without(history, hiddenIn(history, keep));
const without = (history: readonly ChatMessage[], oldest: number): readonly ChatMessage[] => {
  let hide = oldest;
  if (hide === 0) return history;
  return history.map((m) => {
    if (m.role !== 'tool' || hide === 0) return m;
    hide -= 1;
    return { ...m, output: MASKED };
  });
};

/** **Masking, switched off for a bench arm** (plan S6 lever 2 and S8, a removal test): `BRIEFY_MASK_OUTPUTS=0` shows
 *  every output whole and asks the vendor to clear none. Unset outside a bench run. */
export const maskingOn = (): boolean => process.env['BRIEFY_MASK_OUTPUTS'] !== '0';

/** What a request to `provider` carries of the history: all of it and the count to clear, where the vendor clears;
 *  the outputs masked here, everywhere else. */
export const shownTo = (provider: Pick<Provider, 'clearsOutputs'>, history: readonly ChatMessage[], keep: number): Pick<ChatRequest, 'messages' | 'clearOutputs'> => {
  if (!maskingOn()) return { messages: history };
  return shownLess(provider, history, hiddenIn(history, keep));
};

/** The same with the count already chosen: a chat hides none until its thread is full, then as many as `fuller` says. */
export const shownLess = (provider: Pick<Provider, 'clearsOutputs'>, history: readonly ChatMessage[], oldest: number): Pick<ChatRequest, 'messages' | 'clearOutputs'> =>
  provider.clearsOutputs === true ? { messages: history, clearOutputs: oldest } : { messages: without(history, oldest) };

/** How many of a full thread's outputs go: the steps a worker's go in, and never fewer than already went. */
export const fuller = (history: readonly ChatMessage[], keep: number, already: number): number => Math.max(already, hiddenIn(history, keep));
