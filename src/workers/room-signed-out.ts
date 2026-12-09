// A room's CLI on its own login screen (sign in on the fly, 2026-10-05): its login lapsed while you were away, or the
// copy it was given was turned away. A sign-in made there would stay in that room's private home, and the next room
// would ask again — so the room only says so, once, and the bar offers the sign-in that every room uses
// (`ui/status.ts`). Looked for each time the screen moves, one look at a time; said again only after the screen has
// shown something else in between.
import type { WorkerScreen } from './adapter.js';
import { textOf } from './room-opening.js';

/** Called each time the screen moves: `heard` once per time the login screen comes up. */
export const watchSignedOut = (screen: RegExp | undefined, view: Pick<WorkerScreen, 'view'>, heard: () => void): (() => void) => {
  let shown = false;
  let looking = false;
  let again = false;
  const look = (): void => {
    if (screen === undefined) return;
    if (looking) {
      again = true;
      return;
    }
    looking = true;
    void view.view().then((v) => {
      looking = false;
      const now = v.ok && screen.test(textOf(v.value));
      if (now && !shown) heard();
      if (v.ok) shown = now;
      if (again) {
        again = false;
        look();
      }
    });
  };
  return look;
};
