// One call outside the conversation, on a session taken for it and closed when the call is over: a session that has
// heard nothing, so one call's words are never the next one's context.
import { err, tryCatch, type Result } from '../core/result.js';
import { collectText } from '../providers/stream.js';
import type { ChatRequest, Provider } from '../providers/types.js';
import { cancellationIO, withAbort } from '../core/abort.js';

/** A session's close as a Result: it never rejects, whoever started it. */
const closeOf = (provider: Provider): Promise<Result<void, Error>> => tryCatch(() => provider.close());

/** One call on a session taken for it, closed when the call is over **or at its deadline, if that comes first**, so a
 *  turn cut off is never drained for a turn it will not take and its caller is not kept waiting. **A close that fails is
 *  read here, once, whichever end started it**, and is the call's failure: a rejection nobody reads ends the process. */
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
