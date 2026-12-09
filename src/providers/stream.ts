// The one streaming kernel (R7): fold a vendor event stream into StreamEvents; thrown errors become events.
import { err, ok, toError, type Result } from '../core/result.js';
import { EMPTY_USAGE, type ChatRequest, type Provider, type StreamEvent, type Usage } from './types.js';

export type Step<S> = { readonly state: S; readonly out: StreamEvent | null };

async function* reduceStream<E, S>(
  open: () => Promise<AsyncIterable<E>>,
  step: (ev: E, state: S) => Step<S>,
  initial: S,
): AsyncGenerator<StreamEvent> {
  let state = initial;
  try {
    for await (const ev of await open()) {
      const next = step(ev, state);
      state = next.state;
      if (next.out) yield next.out;
    }
  } catch (cause: unknown) {
    yield { type: 'error', message: toError(cause).message };
  }
}

/** What is made once, the first time it is asked for: a vendor's client, whose SDK is read with its first request (task
 *  row 128) — a daemon whose chat never reaches that API never loads it. */
export const once = <T>(make: () => Promise<T>): (() => Promise<T>) => {
  let made: Promise<T> | null = null;
  return () => (made ??= make());
};

/** A vendor's stream, opened on a client made when first asked for (`once`). */
export const streamOn = <C, E, S>(client: () => Promise<C>, open: (c: C) => Promise<AsyncIterable<E>>, step: (ev: E, state: S) => Step<S>, initial: S): AsyncGenerator<StreamEvent> =>
  reduceStream(async () => open(await client()), step, initial);

/** One call outside the conversation (A1 planner, step 4 reviewer): no tools, no history, no turn events — just
 *  the text the model produced and what it cost. */
export const collectText = async (provider: Provider, req: ChatRequest, signal: AbortSignal): Promise<Result<{ readonly text: string; readonly usage: Usage }, string>> => {
  let text = '';
  let usage: Usage = EMPTY_USAGE;
  let failure: string | null = null;
  for await (const ev of provider.stream(req, signal)) {
    if (ev.type === 'delta') text += ev.text;
    if (ev.type === 'done') usage = ev.usage;
    if (ev.type === 'error') failure = ev.message;
  }
  return failure === null ? ok({ text, usage }) : err(failure);
};
