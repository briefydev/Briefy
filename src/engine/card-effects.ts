// The effects that watch the cards and the keys, split from `effects.ts` at the 300-line cap (R6): the window's title
// counts the cards awaiting you; a card `ctrl+q` opened over a CLI whose keys you held gives them back once it is
// answered or put away (`ui/card-home.ts keysBack`); and **a room's tab is its CLI** — whatever path left you on one
// with the keys elsewhere, they go back into it (`ui/room-keys.ts keysDue`, the owner, 2026-10-05).
import { keysBack } from '../ui/card-home.js';
import type { Command } from '../ui/keymap.js';
import { topModal } from '../ui/modal-stack.js';
import type { Notifier } from '../ui/notify.js';
import { arrived, giveKeys, keysDue, reopenRoom, strayLine } from '../ui/room-keys.js';
import { openCards } from '../ui/card-queue.js';
import type { Session } from './session.js';

export const cardEffects = (s: Pick<Session, 'state' | 'patch' | 'derived' | 'props'>, o: { readonly bell: Pick<Notifier, 'title'>; readonly changed: () => void }): readonly (() => void)[] => {
  let titled = -1;
  const title = (): void => {
    const n = openCards(s.state().screen).length;
    if (n === titled) return;
    titled = n;
    o.bell.title(n === 0 ? 'briefy' : `${String(n)} awaiting you · briefy`);
  };
  const giveBack = (): void => {
    const st = s.state();
    const back = keysBack(st.ui, st.screen.questions);
    if (back === null) return;
    s.patch(back);
    o.changed();
  };
  const run = (c: Command): void => {
    if (c.type === 'patch') s.patch(c.patch);
    else if (c.type === 'call') void s.props.client.call(c.method, c.params);
  };
  /** A dialog or a card drawn here, or the login card: answered first, the keys go in once it is gone. Read only when a
   *  room's keys are otherwise due — it asks for the derived state, which reads the whole draft for its menus, and a
   *  key on a long draft must not pay for it (row 41, `draft-speed.test.ts`). */
  const upHere = (): boolean => {
    const st = s.state();
    const d = s.derived();
    return st.screen.login !== null || topModal({ ui: st.ui, question: d.question, popup: d.popup, fronts: st.extra.fronts }) !== null;
  };
  const roomKeys = (): void => {
    const st = s.state();
    const task = (id: string): (typeof st.tree.tasks)[string] | undefined => st.tree.tasks[id];
    const due = keysDue(st.ui, { up: false, task });
    const now = due === null ? strayLine(st.ui, task) : upHere() ? null : giveKeys(st.ui, due);
    if (now === null) return;
    now.forEach(run);
    o.changed();
  };
  // The room in front, as last read: a closed one opens again when you arrive at it (`room-keys.ts arrived`).
  let front: string | null | undefined;
  const wake = (): void => {
    const st = s.state();
    const seen = arrived(st.ui.cockpit, (id) => st.tree.tasks[id], front);
    front = seen.front;
    if (seen.reopen !== null) reopenRoom(seen.reopen).forEach(run);
  };
  return [giveBack, wake, roomKeys, title];
};
