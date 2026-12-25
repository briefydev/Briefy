// The board's presses extend the pane's existing hit test: a row lights or opens, a lane's heading folds it.
import { focusPane, tabOf } from '../ui/cockpit-tree.js';
import type { Target } from '../ui/screens/cockpit-hit.js';
import { openedFrom, openedInChat } from '../ui/keymap-board.js';
import { openTask } from './room-open.js';
import { nowOf, type Session } from './session.js';
import { boardDetails, boardFold } from '../ui/board-actions.js';
import { NO_KEYS, type Ui } from '../ui/keymap.js';
import type { Mouse } from '../ui/mouse.js';
import type { Command } from '../ui/keymap.js';

const REST_MS = 400;
const boardRestOn = (s: Session, hover: Ui['hover']): Partial<Ui> => ({
  boardRest: hover?.hit?.kind === 'board' ? { key: hover.hit.key, due: nowOf(s.props) + REST_MS } : undefined,
});
export const cancelBoardRest = (s: Session): void => {
  if (s.state().ui.boardRest !== undefined) s.patch({ boardRest: undefined });
};
export const boardRestInput = (s: Session, kind: string): void => {
  if (['key', 'paste', 'focus', 'down', 'wheel', 'drag'].includes(kind)) cancelBoardRest(s);
};

const hoverKey = (hover: NonNullable<Ui['hover']>): string | undefined =>
  hover.hit?.kind === 'board' ? hover.hit.key : hover.hit?.kind;
const hoverChanged = (a: Ui['hover'], b: Ui['hover']): boolean => {
  if (a === null || b === null) return a !== b;
  return a.row !== b.row || a.pane !== b.pane || hoverKey(a) !== hoverKey(b);
};
export const boardHover = (s: Session, hover: Ui['hover'], at: Mouse): Partial<Ui> =>
  hoverChanged(hover, s.state().ui.hover) ? { hover, ...(at.kind === 'move' ? boardRestOn(s, hover) : {}) } : {};

const applyBoard = (s: Session, commands: readonly Extract<Command, { readonly type: 'patch' | 'say' }>[], say: (text: string) => void): boolean => {
  for (const command of commands) {
    if (command.type === 'patch') s.patch(command.patch);
    else say(command.text);
  }
  return true;
};

/** First press lights a task; a second opens its tab. A lane's heading folds or opens the lane. */
export const boardPressed = (s: Session, target: Extract<Target, { kind: 'paneRow' }>, o: { readonly attach: () => void; readonly attachRepo: (path: string) => void; readonly say: (text: string) => void }): boolean => {
  const { hit, pane } = target;
  const cockpit = s.state().ui.cockpit;
  if (hit.kind === 'board-details') return applyBoard(s, boardDetails(s.keyContext('', NO_KEYS), hit.key), o.say);
  if (hit.kind === 'board-lane') return applyBoard(s, boardFold(s.keyContext('', NO_KEYS), hit.section), o.say);
  if (hit.kind !== 'board') return false;
  if (!hit.lit || tabOf(cockpit).focused !== pane) {
    s.patch({ boardAt: hit.key, cockpit: focusPane(cockpit, pane) });
    return true;
  }
  s.patch(openedFrom(hit));
  if (hit.repo === undefined && hit.opens === '') return applyBoard(s, openedInChat(s.state().ui, s.state().screen.questions, hit.key), o.say);
  if (hit.repo === undefined) return openTask(s, o.attach, hit.opens);
  o.attachRepo(hit.repo);
  return true;
};
