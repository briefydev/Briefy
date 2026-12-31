// **A line the socket died under is given back, never sent by itself**: unconfirmed once the resend window passed, it
// goes back into the empty draft of the folder it was sent in once the daemon is back and that folder is on screen;
// else it waits in that folder's ↑. A rebuild draws the room from the daemon, so the echo is gone and a sentence says it.
import { DISCONNECTED } from '../ui/client.js';
import { folderName } from '../ui/settings-model.js';
import type { Tell } from '../ui/live.js';
import { reduceEditor } from '../ui/editor.js';
import { updateDraft } from './card-line.js';
import type { Session } from './session.js';

type Lost = Pick<Session, 'state' | 'set' | 'setExtra' | 'updateEditor'>;
const lostLines = (n: number): string => `Briefy lost the connection before your last ${n > 1 ? 'lines were' : 'line was'} confirmed.`;

/** Kept with the folder it was sent in, beside any lost before it. */
export const keepLost = (s: Pick<Session, 'setExtra'>, text: string, folder: string): void => {
  s.setExtra((x) => ({ ...x, lost: [...x.lost, { text, folder }] }));
};

/** The lines lost in the folder on screen, given back now the daemon is back; the others kept for their folder. */
export const giveBack = (s: Lost, say: Tell): void => {
  const { extra, attached, aside, editor } = s.state();
  const here = extra.lost.filter((l) => l.folder === attached.folder);
  if (extra.gone || here.length === 0) return;
  s.setExtra((x) => ({ ...x, lost: x.lost.filter((l) => !here.includes(l)) }));
  const empty = (aside?.draft ?? editor).text === '', more = here.length > 1 ? ' The others are in ↑.' : '';
  if (empty) updateDraft(s, (e) => reduceEditor(e, { type: 'set', text: here[0]?.text ?? '' }));
  say(`${lostLines(here.length)} ${empty ? `It is back in the input box.${more}` : `Press ↑ to get ${here.length > 1 ? 'them' : 'it'} back.`}`);
};

/** As the daemon is back: what was lost here given back, and a line lost in another folder named. */
export const lostAtBack = (s: Lost, say: Tell): void => {
  const away = s.state().extra.lost.filter((l) => l.folder !== s.state().attached.folder);
  giveBack(s, say);
  const folders = [...new Set(away.map((l) => folderName(l.folder)))].join(', ');
  if (away.length > 0) say(`${lostLines(away.length)} You get ${away.length > 1 ? 'them' : 'it'} back when you open ${folders}.`);
};

/** `createCall`'s refusal hook: a line to the chat the socket took down is kept (`file-task.ts tellsSent`), not refused. */
export const saysLostLine = (s: Lost, say: Tell) => (method: string, error: string): boolean => {
  if (method !== 'turn.run' || !error.startsWith(DISCONNECTED)) return false;
  if (s.state().extra.gone) say(`${lostLines(1)} You get it back when Briefy is back.`);
  else giveBack(s, say);
  return true;
};
