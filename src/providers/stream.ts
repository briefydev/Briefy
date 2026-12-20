// The one streaming kernel (R7): fold a vendor event stream into StreamEvents; thrown errors become events.
import { z } from 'zod';
import { tryAgain, type Fault } from '../core/fault.js';
import { err, ok, toError, type Result } from '../core/result.js';
import { offline } from '../workers/reach.js';
import { spentPlanIn, spentSaid } from './keys.js';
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
    const failed = failedEvent(toError(cause).message, cause);
    yield failed.fault === undefined && !answered(cause) ? { ...failed, dropped: true } : failed;
  }
}

/** Whether the API answered at all: an HTTP status on what its SDK threw. */
const answered = (cause: unknown): boolean => typeof cause === 'object' && cause !== null && 'status' in cause && typeof cause.status === 'number';

/** An API's refusal of the key, as its SDK says it: the status and the API's own sentence (the owner's 401, 2026-10-14). */
const UNAUTHORIZED = 401, FORBIDDEN = 403;
const REFUSED = z.object({ status: z.union([z.literal(UNAUTHORIZED), z.literal(FORBIDDEN)]), apiMessage: z.string() });
const caughtName = (cause: unknown): unknown => (typeof cause === 'object' && cause !== null && 'name' in cause ? cause.name : undefined);

/** What the code that caught a vendor's failure knows of it: the plan's usage spent, Briefy's own clock or stop ending
 *  the request, the API refusing the key, the network never answering. Anything else is said as it came. */
const caughtFault = (message: string, cause: unknown): Fault | undefined => {
  const spec = spentPlanIn(message);
  if (spec !== undefined) return spentSaid(spec);
  if (caughtName(cause) === 'TimeoutError') return tryAgain('The model took too long', 'No answer came in time, so Briefy stopped waiting.');
  if (caughtName(cause) === 'AbortError') return tryAgain('The answer stopped early', 'The request was closed before the model finished.');
  const refused = REFUSED.safeParse(cause);
  if (refused.success) return { what: 'The API key was refused', why: `The model’s API answered ${String(refused.data.status)}: ${refused.data.apiMessage}.`, next: 'Paste a working key with /key', fix: { line: '/key' } };
  return offline(message) ? { what: 'Can’t reach the model', why: 'The internet or DNS isn’t answering.', next: 'It goes again by itself once you’re back online', fix: null } : undefined;
};

/** **A vendor's failure as the turn's last event**, its words as they came and the fault where its catcher knows one. */
export const failedEvent = (message: string, cause?: unknown): { readonly type: 'error'; readonly message: string; readonly fault?: Fault } => {
  const fault = caughtFault(message, cause);
  return fault === undefined ? { type: 'error', message } : { type: 'error', message, fault };
};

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
