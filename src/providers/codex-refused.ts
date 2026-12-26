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

const noted = async (server: Pick<AppServer, 'call'>, params: Readonly<Record<string, unknown>>, note: { readonly text: string; readonly what: string }): Promise<void> => {
  const told = await server.call('thread/inject_items', { threadId: params['threadId'], items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: note.text }] }] });
  if (!told.ok) log(`codex thread not told ${note.what}: ${told.error}`);
};

/** Tells the thread that asked, a sub-agent's too, why its call is refused. One that cannot be told is refused as before. */
export const tellRefused = async (server: Pick<AppServer, 'call'>, params: Readonly<Record<string, unknown>>, why: string): Promise<void> =>
  noted(server, params, { text: `${calledIn(params)} did not run: ${why}`, what: 'why a call was refused' });

/** Tells the thread that asked the user something why it has no answer. */
export const tellUnanswered = async (server: Pick<AppServer, 'call'>, params: Readonly<Record<string, unknown>>, why: string): Promise<void> =>
  noted(server, params, { text: why, what: 'why a question has no answer' });

/** Tells the thread a failed command ran in that a card for a site held it (`OwnDoor.waited`). Said as the command ends, it
 *  comes after the request that carries the command's result: Codex 0.166.0 then makes one more request before it ends the
 *  turn, so the model reads it in the same turn, and the command is named. */
export const tellWaited = async (server: Pick<AppServer, 'call'>, params: Readonly<Record<string, unknown>>, o: { readonly item: Readonly<Record<string, unknown>>; readonly said: string }): Promise<void> =>
  noted(server, params, { text: `${calledIn(o.item)}: ${o.said}`, what: 'of a wait on a card' });
