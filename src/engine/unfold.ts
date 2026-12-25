// When the folded chat opens by itself (the owner, 2026-09-24). A worker tab gives the worker the whole height and
// folds the chat to its strip — its one line and the status line — because the conversation lives on the Briefy
// tab. The strip opens on its own for **an answer to a line you typed there**, and for nothing else: every other
// word still lands where it always did, and still shows above the strip in the corner.
//
// It used to open for any reply at all (P6): the daemon's news, which the front turns into a sentence (T67), and
// every `say()` — a chord that reached nothing, a notice — are replies to the room, so on a worker tab the strip
// would have opened over the worker every time a task moved or a key said something. A command the corner answers
// opens nothing either: over a folded chat the corner says the whole answer, and the conversation keeps it for later.
import { quietedTurn, type ClientAction, type Screen } from '../ui/state.js';
import type { Ui } from '../ui/keymap.js';
import { holdingKeys } from '../ui/breakpoint.js';

/** Whether this event opens a folded chat: `room` is false for an event about another repo, which never reaches
 *  this conversation. Stateful because a turn's kind is said once, at `turn.started`, and its answer arrives in
 *  pieces after it — so the daemon's news is remembered by turn until the turn ends. */
export type Unfold = (a: ClientAction, o: { readonly screen: Screen; readonly room: boolean }) => boolean;

export const unfoldRule = (): Unfold => {
  const turns = turnRule();
  // The dry run's captions are the one other answer (task row 54): each says what your ⏎, `d` or `m` just did,
  // and the last one — merged, Esc goes back — lands while the worker tab `d` opened holds the screen. A one-time
  // tip (`of` 0) is news, not an answer, and opens nothing.
  return (a, o) => (a.type === 'tour.step' ? o.room && a.of > 0 : turns(a, o));
};

/** An answer to a line you typed in this room, and nothing else. */
const turnRule = (): Unfold => {
  const news = new Set<string>();
  return (a, o) => {
    if (a.type === 'turn.started' && a.kind === 'event') news.add(a.turnId);
    if (a.type !== 'turn.delta' && a.type !== 'turn.error') {
      if (a.type === 'turn.done') news.delete(a.turnId);
      return false;
    }
    const yours = o.room && !news.has(a.turnId);
    if (a.type === 'turn.error') news.delete(a.turnId);
    // A refusal opens the chat whatever answered it (`state.ts refused`). An answer with a surface of its own — the
    // corner, a pane, a modal, a card — is read there, so it opens nothing.
    return yours && (a.type === 'turn.error' || quietedTurn(o.screen, a.turnId) === null);
  };
};

/** The patch that opens the session's folded chat for an event, or nothing — so the patch is free on every other
 *  event (P6). The rule sees every event, folded or not: a turn's kind is only said at its start. **History never
 *  opens it** (`replayed`): the transcript's tail read back on connect, a switch or a reconnect is what was
 *  already said, and an old answer to an old line of yours opened the chat on every boot — the split the owner
 *  saw on a worker tab (2026-09-24). The rule still reads it: a news turn still open at connect stays news. */
type Seen = { readonly room?: boolean; readonly replayed?: boolean };
export const unfolding = (held: () => { readonly screen: Screen; readonly ui: Ui }): ((a: ClientAction, o?: Seen) => { readonly ui?: Ui }) => {
  const opens = unfoldRule();
  return (a, o = {}) => {
    const st = held();
    const open = opens(a, { screen: st.screen, room: o.room !== false });
    // Never under a terminal whose keys you hold: an answer to a line from another client or the phone opened the chat
    // and resized your room mid-word (the review, 2026-10-01). It waits in the conversation for `^Q`.
    return open && o.replayed !== true && st.ui.cockpit.dockCollapsed && !holdingKeys(st.ui) ? { ui: { ...st.ui, cockpit: { ...st.ui.cockpit, dockCollapsed: false } } } : {};
  };
};
