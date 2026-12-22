// The one streaming kernel (R7): fold a vendor event stream into StreamEvents; thrown errors become events.
import { z } from 'zod';
import { tryAgain, type Fault } from '../core/fault.js';
import { err, ok, toError, type Result } from '../core/result.js';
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
    // An API's stream threw with no answer and nothing its catcher can name: the connection was cut on the way.
    const failed = failedEvent(toError(cause).message, cause);
    yield failed.fault === undefined && failed.status === undefined ? { ...failed, dropped: true } : failed;
  }
}

/** What was thrown and what it was thrown for, outermost first: an SDK wraps the runtime's own error as its `cause`. */
const CAUSES = 4;
const chainOf = (cause: unknown): readonly object[] => {
  const chain: object[] = [];
  for (let at = cause; typeof at === 'object' && at !== null && chain.length < CAUSES; at = 'cause' in at ? at.cause : null) chain.push(at);
  return chain;
};

/** The HTTP status the API answered with, where its SDK threw one; undefined where no answer came at all. */
const statusOf = (cause: unknown): number | undefined => (typeof cause === 'object' && cause !== null && 'status' in cause && typeof cause.status === 'number' ? cause.status : undefined);

/** The runtime's error codes for a host that was never reached: no address for its name, no route to it, or nothing
 *  listening. Nothing was sent, so sending again at once changes nothing. */
const NEVER_REACHED: ReadonlySet<string> = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN']);
const neverReached = (cause: unknown): boolean => chainOf(cause).some((at) => 'code' in at && typeof at.code === 'string' && NEVER_REACHED.has(at.code));

/** An API's refusal of the key, as its SDK says it: the status and the API's own sentence (the owner's 401, 2026-10-14). */
const UNAUTHORIZED = 401, FORBIDDEN = 403;
const REFUSED = z.object({ status: z.union([z.literal(UNAUTHORIZED), z.literal(FORBIDDEN)]), apiMessage: z.string() });
const caughtName = (cause: unknown): unknown => (typeof cause === 'object' && cause !== null && 'name' in cause ? cause.name : undefined);

/** What the code that caught a vendor's failure knows of it: the plan's usage spent, Briefy's own clock or stop ending
 *  the request, the API refusing the key, a host never reached. Each but the first is read off what was thrown, never
 *  off its words. Anything else is said as it came. */
const caughtFault = (message: string, cause: unknown): Fault | undefined => {
  const spec = spentPlanIn(message);
  if (spec !== undefined) return spentSaid(spec);
  if (caughtName(cause) === 'TimeoutError') return tryAgain('The model took too long', 'No answer came in time, so Briefy stopped waiting.');
  if (caughtName(cause) === 'AbortError') return tryAgain('The answer stopped early', 'The request was closed before the model finished.');
  const refused = REFUSED.safeParse(cause);
  if (refused.success) return { what: 'The API key was refused', why: `The model’s API answered ${String(refused.data.status)}: ${refused.data.apiMessage}.`, next: 'Paste a working key with /key', fix: { line: '/key' } };
  return neverReached(cause) ? { what: 'Can’t reach the model', why: 'The internet or DNS isn’t answering.', next: 'It goes again by itself once you’re back online', fix: null } : undefined;
};

type Failed = Extract<StreamEvent, { type: 'error' }>;

/** **A vendor's failure as the turn's last event**, its words as they came, with what its catcher knows from what was
 *  thrown: the fault, and the status the API answered with. Words alone mark neither a network nor a limit. */
export const failedEvent = (message: string, cause?: unknown): Failed => {
  const fault = caughtFault(message, cause), status = statusOf(cause);
  return { type: 'error', message, ...(fault === undefined ? {} : { fault }), ...(status === undefined ? {} : { status }) };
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
