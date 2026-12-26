// One line put to an agent's session: on the effort you chose, and with the session's mode as it was after a command of
// the CLI's own.
import { tryCatch, type Result } from '../core/result.js';
import { levelled } from './acp-effort.js';
import { putBack } from './acp-resume.js';
import { blocks, type Live, type Said, type Shown, type Turn } from './acp-session.js';
import type { ChatRequest } from './types.js';

export type Line = { readonly req: ChatRequest; readonly owner: string; readonly said: Said; readonly turn: Turn };
/** The agent's answer to the prompt; null where the turn was stopped before the session was sent it. */
export const prompted = async (at: Live, { req: { bare, effort }, said, turn: { feed, abort } }: Line, shown: Shown): Promise<Result<Readonly<Record<string, unknown>>, Error> | null> => {
  const level = await levelled(at, effort, shown);
  if (level !== null) feed.push({ type: 'unmodeled', kind: 'effort', text: level });
  if (abort.aborted) return null;
  const before = at.stands, answer = await tryCatch(() => at.wire.call('session/prompt', { sessionId: at.session, prompt: blocks(said) }));
  const back = bare === true ? await putBack(at, before) : null;
  if (back !== null) feed.push({ type: 'unmodeled', kind: 'session', text: back });
  return answer;
};
