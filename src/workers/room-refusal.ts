// A room's CLI out of quota (task row 52): its own words, read where it says them — never a word that merely shows up
// in a file or a command's output. Read from each CLI's installed code, and run against a stand-in API that refused it
// (2026-10-03, no model called) — with a 429 for the first three:
//
// - **The first CLI** says it by its hook: a stop that failed (`StopFailure`) of the kind `rate_limit`, its last
//   message the CLI's own line — "You've hit your session limit · resets 5pm" (2.1.287 fires that hook for every turn
//   an API error ends). `rate_limit` is also its server's own throttle, "not your usage limit", so the words decide.
// - **Codex** has no hook for it: 0.157.1 ended the turn with no Stop, its title at rest, and drew its error cell —
//   `■ You’ve hit your usage limit. …` at the row's start, in red.
// - **Gemini** neither: 0.62.0 held the turn on its own dialog, its title still "Working…", the dialog's body
//   "│ Usage limit reached for <model>." over "│ /stats model for usage details".
// - **Copilot** by its own `ErrorOccurred` hook (task row 53): 1.0.89 fires it for each model call that failed, the
//   vendor's error code in it; against a stand-in that answered 402, its dialect read the two codes it calls quota and
//   never tries again as the turn's failure (`copilot-room.ts`).
// - **Cursor** nowhere a room can see — its screen draws the server's title, its stop hook says only "error" — but its
//   server's code rides the answer the room's masked login carries: a stand-in that ended its agent's stream on a usage
//   limit was heard there (`cursor-refusal.ts`).
//
// A screen is read only once it has gone still while its room works — a turn that runs keeps its spinner moving — and
// a line is said once: each is known by the row it was first drawn on, counted from the terminal's first row, so it
// keeps its place as it scrolls; what is on the screen when you send a prompt is old news.
import type { ScreenView } from '../core/rpc.js';
import type { WorkerScreen } from './adapter.js';
import type { Hook } from './hooks.js';
import type { RoomState } from './room-signals.js';

/** A plan's own CLI at its plan's limit, by the words its last message opens with (the room's and a worker's turn's alike,
 *  `harness/quota.ts`): only the opening, so work that fails while it talks of a limit is still a failure. */
export const PLAN_LIMIT = /^(?:You['’]ve hit your|You['’]ve reached your|You['’]re out of (?:usage credits|extra usage)|Your org is out of usage)/u;
/** **Of those, a window that reopens by itself** — what a turn may wait for. A spend cap reached, credits gone or a model
 *  the plan does not cover end by the owner's hand alone: they name no reset or say "Switch to another model", and held as a
 *  window they were asked again for ever, the vendor's words and their remedy never shown. */
const OWNERS_TO_LIFT = /\bswitch to another model\b|\bspend limit\b/iu;
const A_LIMIT = /^You['’]ve (?:hit|reached) your/u;
export const planWindow = (said: string): boolean => PLAN_LIMIT.test(said) && !OWNERS_TO_LIFT.test(said) && (A_LIMIT.test(said) || /\bresets\b/u.test(said));

/** A room at work whose screen is still this long is read for its CLI's refusal: a turn that runs keeps its spinner
 *  moving, and Codex's and Gemini's refusals left theirs still (2026-10-03). */
export const REFUSAL_STILL_MS = 1000;

/** How a CLI says it is out of quota, and where. `hook`: the stop its hook says failed, of the kind `failed`, whose
 *  last message the words open. `screen`: rows it draws — the words a global, multiline pattern whose first group is
 *  what the row says. `login`: its vendor's answers, as the room's masked login hears them (`login-mask.ts`): the room
 *  listens there, and stops when it closes. */
export type Refusal =
  | { readonly where: 'hook'; readonly failed: string; readonly words: RegExp }
  | { readonly where: 'screen'; readonly words: RegExp }
  | { readonly where: 'login'; readonly heard: (refused: (words: string) => void) => () => void };

/** The CLI's words where its hook says a turn stopped on its quota, or null. */
export const refusedIn = (refusal: Refusal | undefined, hook: Hook): string | null => {
  if (refusal?.where !== 'hook' || hook.hook_event_name !== 'StopFailure' || hook.error !== refusal.failed) return null;
  const said = hook.last_assistant_message ?? '';
  return refusal.words.test(said) ? said : null;
};

/** One place the words are drawn: the row they start on, counted from the terminal's first row, and what they say. */
type Drawn = { readonly row: number; readonly said: string };

/** Every place a screen draws the words. The scrollback's rows come first in a view, and `retired` counts every row
 *  that ever left the top, so the screen's first kept row is `retired` less the scrollback kept. */
const drawnOn = (v: ScreenView, words: RegExp): readonly Drawn[] => {
  const rows = v.rows.map((row) => row.map((run) => run.t).join(''));
  const first = v.retired - (rows.length - v.size.rows);
  const text = rows.join('\n');
  return [...text.matchAll(words)].map((m) => ({ row: first + text.slice(0, m.index).split('\n').length - 1, said: (m[1] ?? m[0]).trim() }));
};

/** The places a screen draws the words that were not drawn there at the last look — `seen` keeps the rows, so a line
 *  is fresh once however the screen moves — newest last. Shared by the refusal and a room's model (`room-chosen.ts`). */
export const freshOn = (v: ScreenView, words: RegExp, seen: Set<number>): readonly Drawn[] => {
  const drawn = drawnOn(v, words);
  const fresh = drawn.filter((d) => !seen.has(d.row));
  for (const d of drawn) seen.add(d.row);
  return fresh;
};

export type RefusalWatch = {
  /** The screen moved: looked at once it has been still a while, while the room works. */
  readonly moved: (state: RoomState) => void;
  /** A prompt went in: every refusal on the screen now is an old one. */
  readonly asked: () => void;
  readonly close: () => void;
};

const NOTHING: RefusalWatch = { moved: () => undefined, asked: () => undefined, close: () => undefined };

/** A room's screen watched for its CLI's refusal — `refused` hears the newest one drawn, once — or its login listened
 *  to, until it closes. */
export const watchRefusals = (refusal: Refusal | undefined, screen: Pick<WorkerScreen, 'view'>, refused: (said: string) => void): RefusalWatch => {
  if (refusal?.where === 'login') return { ...NOTHING, close: refusal.heard(refused) };
  if (refusal?.where !== 'screen') return NOTHING;
  const seen = new Set<number>();
  let still: NodeJS.Timeout | null = null;
  const look = async (o: { readonly old: boolean }): Promise<void> => {
    const v = await screen.view();
    if (!v.ok) return;
    if (o.old) seen.clear();
    const last = freshOn(v.value, refusal.words, seen).at(-1);
    if (!o.old && last !== undefined) refused(last.said);
  };
  const stop = (): void => {
    if (still !== null) clearTimeout(still);
    still = null;
  };
  return {
    moved: (state) => {
      stop();
      if (state !== 'working') return;
      still = setTimeout(() => {
        still = null;
        void look({ old: false });
      }, REFUSAL_STILL_MS);
      still.unref();
    },
    asked: () => {
      void look({ old: true });
    },
    close: stop,
  };
};
