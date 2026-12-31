// **A line the socket died under is given back, never sent by itself** (R2 #4): unconfirmed once the resend window
// passed, it goes back into an empty composer on its folder when the daemon is back, else it waits in ↑. A rebuild
// draws the room from the daemon, so the echo is gone: the sentence is said when the daemon is back.
import { isObject } from '../core/schema.js';
import { DISCONNECTED } from '../ui/client.js';
import { reduceEditor } from '../ui/editor.js';
import type { Tell } from '../ui/live.js';
import type { Session } from './session.js';

export const LOST = 'Briefy lost the connection before your last line was confirmed.';

/** Back where it was typed, or said to be in ↑; nothing where no line was lost. */
export const giveBack = (s: Pick<Session, 'state' | 'setExtra' | 'updateEditor'>, say: Tell): void => {
  const { lost } = s.state().extra;
  if (lost === undefined) return;
  s.setExtra((x) => ({ ...x, lost: undefined }));
  const here = lost.folder === s.state().attached.folder && s.state().editor.text === '';
  if (here) s.updateEditor((e) => reduceEditor(e, { type: 'set', text: lost.text }));
  say(`${LOST} ${here ? 'It is back in the input box.' : 'Press ↑ to get it back.'}`);
};

/** `createCall`'s refusal hook for a line to the chat the socket took down: kept for the daemon's return. */
export const keepsLostLine = (s: Pick<Session, 'state' | 'setExtra' | 'updateEditor'>, say: Tell) => (method: string, params: unknown, error: string): boolean => {
  if (method !== 'turn.run' || !error.startsWith(DISCONNECTED) || !isObject(params) || typeof params['input'] !== 'string') return false;
  s.setExtra((x) => ({ ...x, lost: { text: String(params['input']), folder: s.state().attached.folder } }));
  if (s.state().extra.gone) say(`${LOST} You get it back when Briefy is back.`);
  else giveBack(s, say);
  return true;
};
