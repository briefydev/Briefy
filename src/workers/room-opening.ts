// A CLI's opening question the room has already answered (task row 6, the night of 2026-09-30): from 0.157 Codex opens
// a room's untrusted worktree on its "Folder access" screen, every time, and its two choices are to open restricted —
// the room's own choice, made on its command line — or to quit. A race's Codex sat on that screen until someone came
// by to press Enter. So the room answers it as it opens, and your first sight of the room is the CLI's prompt.
// A question with a real choice in it — a folder to trust or not — stays yours (`copilot-room.ts`, `cursor-room.ts`).
//
// **Drawn is not yet listening** (task row 36, measured on 0.157.1 through this terminal): Codex draws the screen
// before it reads keys, and an Enter typed the moment it appears was dropped in 3 of 4 opens — the screen stayed, and
// a room sat on it in the play test. Typed 300 ms later it landed 8 of 8. So the answer is looked at again after that
// gap, and typed again only while the very same screen is still there; it is done once the screen has gone.
import { PTY } from '../core/budgets.js';
import type { ScreenView } from '../core/rpc.js';
import type { WorkerScreen } from './adapter.js';

/** A screen the CLI may open on, and the keys that give the room's answer to it. */
export type Opening = { readonly screen: RegExp; readonly keys: string };

/** The rows on the terminal now, as text: what an opening — or a login screen (`room-signed-out.ts`) — is looked for in. */
export const textOf = (v: ScreenView): string =>
  v.rows
    .slice(-v.size.rows)
    .map((row) => row.map((run) => run.t).join(''))
    .join('\n');

/** Called each time the screen moves while the room opens: one look at a time — a move during a look is looked at
 *  after it — and the answer typed when the screen is there, again if it is still there a gap later, never past it. */
export const openingAnswer = (opening: Opening | undefined, screen: Pick<WorkerScreen, 'view' | 'type'>, now: () => number = Date.now): (() => void) => {
  let asked = opening;
  let looking = false;
  let again = false;
  /** An answer typed whose effect is not yet looked at: a move in the gap types nothing. */
  let waiting = false;
  let typed = false;
  const until = now() + PTY.openingMs;
  const look = (): void => {
    if (asked === undefined) return;
    if (looking) {
      again = true;
      return;
    }
    if (now() > until) {
      asked = undefined;
      return;
    }
    looking = true;
    void screen.view().then((v) => {
      looking = false;
      if (asked !== undefined && v.ok) {
        if (!asked.screen.test(textOf(v.value))) {
          if (typed) asked = undefined;
        } else if (!waiting) {
          screen.type(Buffer.from(asked.keys));
          typed = true;
          waiting = true;
          setTimeout(() => {
            waiting = false;
            look();
          }, PTY.openingRetryMs).unref();
        }
      }
      if (again) {
        again = false;
        look();
      }
    });
  };
  return look;
};
