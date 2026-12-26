// One line put to an agent's session: with the session's mode as it was after a command of
// the CLI's own.
import { tryCatch, type Result } from '../core/result.js';
import { putBack } from './acp-resume.js';
import { blocks, type Live, type Said, type Turn } from './acp-session.js';
import type { ChatRequest } from './types.js';

export type Line = { readonly req: ChatRequest; readonly owner: string; readonly said: Said; readonly turn: Turn };
/** The agent's answer to the prompt; null where the turn was stopped before the session was sent it. */
export const prompted = async (at: Live, { req: { bare }, said, turn: { feed, abort } }: Line): Promise<Result<Readonly<Record<string, unknown>>, Error> | null> => {
  if (abort.aborted) return null;
  const before = at.stands, answer = await tryCatch(() => at.wire.call('session/prompt', { sessionId: at.session, prompt: blocks(said) }));
  const back = bare === true ? await putBack(at, before) : null;
  if (back !== null) feed.push({ type: 'unmodeled', kind: 'session', text: back });
  return answer;
};
