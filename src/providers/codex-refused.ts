// **Codex has no words for a refusal**: an approval's answer is a decision alone, and the model reads "rejected by user"
// whoever refused and why. The reason goes into the thread just before the answer, and the model reads it right after the
// refused call. Measured 2026-12-23 on Codex 0.163.0 and 0.166.0 with a stand-in model: `thread/inject_items` keeps the
// call's own result, where a line steered into the turn (`turn/steer`) replaced it.
import { log } from '../core/log.js';
import type { AppServer } from './codex-app.js';
import { commandOf } from './command-actions.js';

const SHOWN_CHARS = 200;
/** The call a reason is about, as the model wrote it, where it names a command: several may be refused at once. */
const calledIn = (params: Readonly<Record<string, unknown>>): string => {
  const command = commandOf(params);
  return command === '' ? 'The call' : JSON.stringify(command.length > SHOWN_CHARS ? `${command.slice(0, SHOWN_CHARS)}…` : command);
};

/** Tells the thread that asked, a sub-agent's too, why its call is refused. One that cannot be told is refused as before. */
export const tellRefused = async (server: Pick<AppServer, 'call'>, params: Readonly<Record<string, unknown>>, why: string): Promise<void> => {
  const text = `${calledIn(params)} did not run: ${why}`;
  const told = await server.call('thread/inject_items', { threadId: params['threadId'], items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] }] });
  if (!told.ok) log(`codex thread not told why a call was refused: ${told.error}`);
};
