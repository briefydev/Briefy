// A push of a session with no sandbox, put to the daemon by the process that holds the session. Each refusal says what
// makes the push go through, since git prints it to whoever pushed.
import type { Result } from '../core/result.js';
import type { RoomPush } from './session-calls.js';

const NO_DAEMON = 'not pushed: Briefy’s daemon is not running, so nobody could be asked about this push. Open Briefy, then push again.';
/** The daemon has nobody to ask about this session's pushes. */
export const PUSH_NOT_ASKED = 'not pushed: Briefy does not ask about pushes from this session. Push from a terminal of your own.';

type Ask = (method: string, value: unknown, signal?: AbortSignal) => Promise<Result<unknown, string>>;
/** `connected`: whether a daemon holds the process this runs in, read once its answer is here. */
export const pushOver = (ask: Ask, workerId: string, connected: () => boolean): RoomPush => async (push, signal) => {
  const said = await ask('push', { workerId, push }, signal);
  if (said.ok && (said.value === null || typeof said.value === 'string')) return said.value;
  return connected() ? `not pushed: ${said.ok ? 'Briefy’s answer could not be read' : said.error}. Push again in a moment.` : NO_DAEMON;
};
