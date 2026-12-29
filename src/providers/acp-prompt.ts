// One line put to an agent's session: a command that publishes with the user's yes, on the effort you chose, and with the
// session's mode as it was after a command of the CLI's own.
import { tryCatch, type Result } from '../core/result.js';
import { postingIn } from './acp-commands.js';
import { levelled } from './acp-effort.js';
import { putBack } from './acp-resume.js';
import { blocks, type Live, type Said, type Shown, type Turn } from './acp-session.js';
import type { ChatRequest } from './types.js';

export type Line = { readonly req: ChatRequest; readonly owner: string; readonly said: Said; readonly turn: Turn };
type Answer = Result<Readonly<Record<string, unknown>>, Error>;
type On = { readonly front?: string | undefined; readonly pick?: string | undefined; readonly shown: Shown };

/** The agent's answer to the prompt; null where the turn was stopped before the session was sent it. */
export const prompted = async (at: Live, line: Line, o: On): Promise<Answer | null> => {
  const { req: { bare }, said, turn: { feed, abort, own } } = line, posting = bare === true ? postingIn(o.front, said.content) : null;
  if (posting === null) return put(at, line, o);
  const row = await own.posting(posting, abort);
  if (row === null && !abort.aborted) feed.push({ type: 'delta', text: `“${said.content}” was not sent to the CLI: it publishes, and it has no yes from you on a card.` });
  if (row === null) return null;
  const answer = await put(at, line, o);
  own.observe({ sessionUpdate: 'tool_call_update', toolCallId: row, status: answer?.ok === true ? 'completed' : 'failed', rawOutput: answer?.ok === true ? 'sent to the CLI' : 'the CLI did not answer it' });
  return answer;
};

const put = async (at: Live, { req: { bare, effort }, said, turn: { feed, abort } }: Line, o: On): Promise<Answer | null> => {
  const level = await levelled(at, effort, o);
  if (level !== null) feed.push({ type: 'unmodeled', kind: 'effort', text: level });
  if (abort.aborted) return null;
  const before = at.stands, answer = await tryCatch(() => at.wire.call('session/prompt', { sessionId: at.session, prompt: blocks(said) }));
  const back = bare === true ? await putBack(at, before) : null;
  if (back !== null) feed.push({ type: 'unmodeled', kind: 'session', text: back });
  return answer;
};
