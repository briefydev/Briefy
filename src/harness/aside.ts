// One call outside the conversation, on a session taken for it and closed when the call is over (16.5): a session that
// has heard nothing, so one call's words are never the next one's context (aside-history, 2026-09-13).
import { err, tryCatch, type Result } from '../core/result.js';
import { collectText } from '../providers/stream.js';
import type { ChatRequest, Provider } from '../providers/types.js';
import { cancellationIO, withAbort } from '../core/abort.js';

/** A session's close as a Result: it never rejects, whoever started it. */
const closeOf = (provider: Provider): Promise<Result<void, Error>> => tryCatch(() => provider.close());

/** One call on a session taken for it, closed when the call is over — **or at its deadline, if that comes first**
 *  (R20 pass 8, aside filed). The session ends with the call either way, so a turn cut off at the deadline is not
 *  drained for a next turn it never takes, and the caller — a worker held on the answerer's five seconds — is not
 *  kept waiting for one.
 *
 *  **A close that fails is read here, once, whichever end started it** (aside-tail row 2). The deadline's close
 *  used to be `void`ed while the call was still winding down, so a close that rejected rejected into nobody — an
 *  unhandled rejection, which ends a Node process — and then threw out of a function whose callers are promised a
 *  Result. It is the call's failure now: a session left open is not a call that ended as it should. */
export const spend = (provider: Provider, req: ChatRequest, deadline: AbortSignal): ReturnType<typeof collectText> => cancellationIO(async (stop) => {
  const signal = stop === undefined ? deadline : AbortSignal.any([stop, deadline]);
  let closing: Promise<Result<void, Error>> | null = null;
  const close = (): Promise<Result<void, Error>> => (closing ??= closeOf(provider));
  const atDeadline = (): void => {
    void close();
  };
  signal.addEventListener('abort', atDeadline, { once: true });
  const collected = await tryCatch(() => withAbort(collectText(provider, req, signal), stop));
  signal.removeEventListener('abort', atDeadline);
  const closed = await close();
  const outcome = collected.ok ? collected.value : err(collected.error.message);
  if (closed.ok) return outcome;
  return err(`${outcome.ok ? 'answered' : outcome.error} — and its session did not close: ${closed.error.message}`);
});
