// A click while you hold a terminal's keys — your CLI in a room, a worker's own terminal (the review of 2026-10-01).
// One that **shows something else** — another tab, pane, row or repo, or the keys' help — leaves the terminal the `^Q`
// way first: the view used to move while every key went on into a room nobody could see any more, and a repo switch
// left without the detach that tells the room you left. One that **opens a dialog over it** — the `+` box, a right
// click — keeps it: that dialog has the keys until it closes, then the terminal has them again (`keymap-stack.ts
// firstKeys`). Split from `pointing.ts`, which is held to three hundred lines.
import { holdingKeys } from '../ui/breakpoint.js';
import { focusPane, selectTab, tabOf, workerOfTab, type Cockpit } from '../ui/cockpit-tree.js';
import { openRoom } from '../ui/tree.js';
import { NEW_TAB_HIT } from '../ui/screens/cockpit-tabs.js';
import type { Session } from './session.js';

type Deps = {
  /** What `^Q` does, run the way the bar's attach word runs it (`loop.ts attachWord`). */
  readonly leave: () => void;
  /** `+`: the new-work box over whatever is in front. */
  readonly plus: () => boolean;
  readonly patch: (c: Cockpit) => boolean;
  /** Into a room: the keys go to its CLI, as `^A a` gives them. */
  readonly enter: (taskId: string) => void;
};

/** The clicks that may leave the terminal: what a pane, a tab and a look away do while you hold its keys. */
export type HeldClicks = {
  readonly lookAway: (to: string | null | undefined) => void;
  readonly pane: (id: string, c: Cockpit) => boolean;
  readonly tab: (id: string, c: Cockpit) => boolean;
};

export const heldClicks = (s: Pick<Session, 'state'>, d: Deps): HeldClicks => {
  /** Leave the terminal you hold unless `to` — what the click shows — is that terminal. */
  const lookAway = (to: string | null | undefined): void => {
    const { ui } = s.state();
    if (holdingKeys(ui) && to !== ui.attached) d.leave();
  };
  return {
    lookAway,
    pane: (id: string, c: Cockpit): boolean => {
      lookAway(tabOf(c).panes[id]?.subject);
      return d.patch(focusPane(c, id));
    },
    tab: (id: string, c: Cockpit): boolean => {
      if (id === NEW_TAB_HIT) return d.plus();
      if (id === tabOf(c).id) return d.patch(selectTab(c, id));
      lookAway(null);
      d.patch(selectTab(c, id));
      // **A room's tab, clicked, is the room** (the owner, 2026-10-01: "unable to type inside the room"): the click
      // that left it the `^Q` way used to bring you back to a CLI whose keys were nobody's, under Briefy's composer.
      const room = workerOfTab(s.state().ui.cockpit);
      if (room !== null && s.state().ui.attached === null && openRoom(s.state().tree.tasks[room])) d.enter(room);
      return true;
    },
  };
};
