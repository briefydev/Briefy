// New chat: the conversation starts anew, here and in the terminal, since both show the same one. The daemon knows whether
// an answer runs; where one does it clears nothing, and the panel asks once whether that answer may be stopped.
import type { ToPanel } from '../src/browser/protocol.js';
import { must } from './page.js';

/** The chat begun anew, or not. Any of these says that this Briefy can start one from here. */
type OfChat = Extract<ToPanel, { type: 'cleared' | 'kept' | 'uncleared' }>;
export const OF_CHAT = {
  cleared: (): OfChat => ({ type: 'cleared' }),
  kept: (): OfChat => ({ type: 'kept' }),
  uncleared: (): OfChat => ({ type: 'uncleared' }),
};
export const isOfChat = (m: ToPanel): m is OfChat => Object.hasOwn(OF_CHAT, m.type);

type Heard = { /** `stops`: the user said that the answer that runs may end. */ readonly onClear: (stops: boolean) => void; readonly onCleared: () => void };
export type Clear = {
  readonly hear: (m: OfChat) => void;
  /** The connection is gone, and with it what is known of the daemon. */
  readonly away: () => void;
};
export const installClear = ({ onClear, onCleared }: Heard): Clear => {
  const button = must('clear'), box = must('clear-ask'), keep = must('clear-keep');
  const leave = (): void => {
    box.hidden = true;
    button.focus();
  };
  button.addEventListener('click', () => { onClear(false); });
  keep.addEventListener('click', leave);
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') leave(); });
  must('clear-stop').addEventListener('click', () => {
    box.hidden = true;
    onClear(true);
    must('input').focus();
  });
  return {
    hear: (m) => {
      button.hidden = false;
      box.hidden = m.type !== 'uncleared';
      if (m.type === 'uncleared') keep.focus();
      if (m.type === 'cleared') onCleared();
    },
    away: () => {
      button.hidden = true;
      box.hidden = true;
    },
  };
};
