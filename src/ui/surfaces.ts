// Which surface answers which command (pass 4 §2). **One table, and the client reads it** — the daemon's handler
// is unchanged and still answers every one of them with text, because the relay and any client with no screens
// have nothing else to read (R25). What changes is who decides the *rendering*: a cockpit has panes, dialogs and
// a corner, so a command's answer is drawn there rather than pushed into the middle of a conversation.
//
// That paragraph is the defect the whole pass is about. 43 of the 46 commands answered with text into the
// transcript; the three that did not (`/model`, `/mode`, `/board`, and `/diff` since the second pass) were the
// only ones that felt like a product. The audit's reasoning is in
// `notes/sessions/2026-09-08-commands-audit.md`; this file is only the answer it arrived at.
//
// **Step 1 wrote it, step 2 wired the rest of it.** The `modal` and `pane` rows are read by `derive.ts
// screenCommand`; the `toast` rows are read by `ui/state.ts`, which keeps such an answer under the line you
// typed, and by `engine/loop.ts`, which says it in the corner too. Nothing is deleted in any of the three steps but
// the last, so every name below is still a real command.
import { namesTask } from '../core/task-name.js';

/** Where a command's answer is drawn. `text` is the honest fallback: a command with no surface of its own still
 *  answers, in the conversation, exactly as it always has. */
export type Surface = 'pane' | 'modal' | 'toast' | 'card' | 'text';

/** The table. Read it as the audit's last column: what a person sees when they run the thing.
 *
 *  - a **pane** for what you read for a while — a change, a worker's own trail, a review;
 *  - a **modal** for what you read once and act on;
 *  - a **toast** for what happened, in the corner, and kept in the conversation when the corner lets go;
 *  - a **card** for what needs your word before anything else moves. */
export const SURFACE: Readonly<Record<string, Surface>> = {
  '/diff': 'pane',
  '/trace': 'pane',
  '/review': 'pane',
  '/report': 'modal',
  '/why': 'modal',
  '/memory': 'modal',
  '/model': 'modal',
  '/mode': 'modal',
  '/help': 'modal',
  '/merge': 'toast',
  '/pr': 'toast',
  '/pause': 'toast',
  '/resume': 'toast',
  '/kill': 'toast',
  '/drop': 'toast',
  '/remove': 'toast',
  '/status': 'toast',
  '/budget': 'toast',
  '/repo': 'toast',
  '/tell': 'toast',
  '/rename': 'toast',
  '/into': 'toast',
  '/forget': 'toast',
  '/dismiss': 'toast',
  '/init': 'card',
};

/** The command a typed line runs, or `''`. The name only — `/report 3` and `/report` are the same command, and
 *  a line that merely begins with a slash-shaped word is not one (`/usr/bin` is a path). */
export const commandOf = (line: string): string => {
  const first = line.trim().split(/\s+/u)[0] ?? '';
  return /^\/[a-z]+$/u.test(first) ? first : '';
};

/** The argument after the command name, trimmed — `/report 3` → `3`, `/memory` → `''`. */
export const argOf = (line: string): string => line.trim().slice(commandOf(line).length).trim();

/** The two modals a command **asks the daemon for**, and the kind each opens. The other modals in the table
 *  above are already on screen state of their own — the picker, the dial, the plan — so they are opened where
 *  that state lives; these two have no state until something is fetched, which is what an `Ask` is. `/checks` is
 *  a line the chat answers: as a dialog a card hid it, and it showed nothing (live drive, 2026-12-11). */
const ASKS: Readonly<Record<string, 'report' | 'memory'>> = { '/report': 'report', '/memory': 'memory' };

/** The ask a typed line makes, or null. Reads the table above rather than a second list: a command that stops
 *  being a modal stops opening one, in one edit (R7). */
export const askOf = (line: string): { readonly kind: 'report' | 'memory'; readonly arg: string } | null => {
  const name = commandOf(line);
  const kind = ASKS[name];
  if (kind === undefined || SURFACE[name] !== 'modal') return null;
  return { kind, arg: argOf(line) };
};

/** Rows the table calls a toast whose answer is, today, still a **read** — and a read does not belong in a corner
 *  that expires. Found by driving what the table recorded rather than trusting it; wired on the name alone,
 *  `/repo` put a whole checkout's state into a card that vanishes after a few seconds.
 *
 *  The surface is a property of the **answer**, not of the name — the same insight as `ACTS` one turn further —
 *  so it is decided here, beside the table, and not by a second list somewhere else (R7).
 *
 *  · `/repo` and `/budget` are a read **bare** and a move with an argument, which is exactly what §2 writes:
 *    "`/repo` on a move". Bare, `/repo` is your branch, what is uncommitted, your last commits and the repos
 *    whose folder is gone; `/budget` is the ceiling and what has been spent against it.
 *  · `/status` is a read whichever way it is typed, until §3 step 5 folds `/cost` into it and cuts it to the one
 *    line §2 asks for. It carries the fleet and the six limits behind it (P14), and those have no other surface
 *    at all: a toast of twenty rows and a one-liner that drops them are both worse than leaving it where it is.
 *    §25 carries the row. */
const STILL_TEXT: Readonly<Record<string, (arg: string) => boolean>> = {
  '/repo': (arg) => arg === '',
  '/budget': (arg) => arg === '',
  // Bare, `/model` is the picker; with an argument it is a move — `/model add <name> <url>` (D18) — whose one
  // answer line has nowhere else to go.
  '/model': (arg) => arg !== '',
  // The modal draws a kept memory. A task's number is answered in words.
  '/why': (arg) => namesTask(arg, []),
  '/status': () => true,
  // **Two panes the pass never built.** §2 names a pane for `/trace` (the worker's last events as rows) and for
  // `/review`, and §3's item 1 listed the three surfaces that did not exist — neither of these was among them,
  // and no step since has built one. A row here that promises a pane nobody wrote is the table lying about what
  // a person gets, and quieting their text on the strength of it would answer the command with *nothing*.
  // Found by driving every kept command through the real loop (E82), which is the whole reason that gate exists.
  '/trace': () => true,
  '/review': () => true,
};

/** What answers this line. A command with no row here answers with text, which is what it did before this table
 *  existed and what the relay still gets. */
export const surfaceOf = (line: string): Surface => {
  const name = commandOf(line);
  const surface = SURFACE[name];
  if (surface === undefined) return 'text';
  return STILL_TEXT[name]?.(argOf(line)) === true ? 'text' : surface;
};

/** What `^Z` would take back after this line, for the toast's own body; '' where nothing is undoable. The
 *  daemon's undo reads the **event tail** and not the command, so the label is honest however the act was
 *  reached — typed, clicked on a row's menu, or taken from a card. */
const UNDOES: Readonly<Record<string, string>> = { '/merge': 'the merge' };
export const undoOf = (line: string): string => UNDOES[commandOf(line)] ?? '';
