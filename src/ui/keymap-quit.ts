// The quitting chord `^C` (walk 5): what it stops, what it clears, and when its next press quits. Moved out of
// `keymap-cockpit.ts`, which is held to three hundred lines.
import { patch, quitArmed, stopShown } from './keymap-cmd.js';
import type { Command, KeyContext } from './keymap.js';
import { openRoom } from './tree.js';
import { quitAsk } from './parting.js';

/** `^C` interrupts **Briefy's own** work in front of you: the turn while it answers, the draft while there is
 *  one. Then `^C ^C` quits, and `^D ^D` always.
 *
 *  **Every press that does not quit asks to quit** (walk 5): it stops the turn or clears the draft, and says how to
 *  quit, and the next press while that ask stands quits — from any pane, whatever is running. A stop used to ask nothing:
 *  while any turn was open — the chat's, or Briefy's news, unseen with the keys in the right-hand pane — `^C` stopped it
 *  and said nothing, and the next press stopped it again, so `^C` found no way out until every turn had ended. The
 *  ask is about the turn it stopped (`ctrlCTurn`): a line waiting in the queue starts the moment that turn ends, and a
 *  press on that new turn stops it and asks again — never a quit that leaves it running unseen. And it asks only
 *  where the next press would quit: a stop that keeps a typed line says nothing, and the next press clears the line and
 *  asks — the turn stopped already, or not ending at all.
 *
 *  **No key reaches a worker** (the owner, 2026-09-20). T18 row 1 had `^C` pause the running worker on the
 *  focused pane; the owner took it away, because a worker is interfered with through its row's menu — "pause
 *  it", "stop it" — and nowhere else. The menu items and `/pause` and `/kill` all stand; this was a second
 *  handle on the same door, and the model is one door. Nothing here may call `task.pause` or `task.kill`. */
export const ctrlC = (c: KeyContext): Command[] => {
  const { turn, stopped } = stoppedTurn(c);
  const draft = c.editor.text !== '';
  if (quitArmed(c, c.ui.lastCtrlC) && (!c.busy || stopped)) return [{ type: 'quit' }];
  if (c.busy && draft && !stopped) return [stopShown(c), patch({ lastCtrlC: 0, ctrlCTurn: turn })];
  const first: readonly Command[] = draft ? [{ type: 'edit', action: { type: 'clear' } }] : c.busy ? [stopShown(c)] : [];
  return [...first, patch({ lastCtrlC: c.now, ctrlCTurn: turn }), quitAsked(c, '^C')];
};

/** The turn a `^C` stops, if one runs, and whether an earlier press stopped it already. */
const stoppedTurn = (c: KeyContext): { readonly turn: string | null; readonly stopped: boolean } => {
  const turn = c.busy ? (c.turn ?? null) : null;
  return { turn, stopped: turn !== null && turn === c.ui.ctrlCTurn };
};

/** The first of two quitting chords: the ask, with the rooms whose CLI runs on once you quit, off the keys' own rows
 *  (`parting.ts`). A hint of the corner's, never a line of the conversation: it is about a key, and every stop and
 *  clear says it now. */
export const quitAsked = (c: Pick<KeyContext, 'rows'>, chord: string): Command => ({ type: 'say', text: quitAsk(chord, c.rows.filter((r) => openRoom(r) && r.closed !== true).map((r) => r.taskId)), note: 'hint' });
