// What the client says to itself: one line into the conversation, and herdr's own card in the corner (§B7).
//
// Split from `loop.ts` at the 300-line cap (R6). It is worth its own file for the clock: a toast is the one
// thing on screen that has to *stop* on its own, and nothing else is coming to repaint it away.
import { UI } from '../core/budgets.js';
import { quietedTurn } from '../ui/state.js';
import type { Stamped } from '../core/events.js';
import type { Fault } from '../core/fault.js';
import { stoppedBy, TAKEN } from '../core/words.js';
import { taskFailed } from '../harness/fault.js';
import { saidOnTheBus, type Client } from '../ui/client.js';
import type { Painter } from './paint.js';
import { FAILED, type Tell } from '../ui/live.js';
import { isHere, repoCalled } from '../ui/repo-name.js';
import { nowOf, type Session } from './session.js';

/** `quiet` is for the one case where the conversation **already** has this news: a daemon command that answered
 *  in full, whose event then reaches every client for the corner. Without it the room said the same thing twice,
 *  the short form under the long one — driven, E7. Everything else says both, because for everything else the
 *  corner is the only place it is said and a card that expires is not a record. */
export const createSay = (s: Session, painter: Painter) => (text: string, undo = '', o: NonNullable<Parameters<Tell>[2]> & { readonly quiet?: true } = {}): void => {
  // A failure is said as a failure in both places (task row 117): its card in the conversation, its card in the corner.
  // A pane changing is its own answer. Keep its hint out of the chat, except for a reader with no corner.
  if (o.quiet !== true && (o.note !== 'hint' || s.props.caps.reader)) s.dispatch({ type: 'local.note', text, ...(o.note === 'fail' ? { failed: true as const } : {}) });
  // Each card keeps its own clock and the stack walks upward, so a second thing happening does not take the
  // first off the screen before it has been read. Expired ones are dropped here as well as filtered on the way
  // out, or a long session would carry every line it ever said.
  const now = nowOf(s.props);
  s.setExtra((x) => ({ ...x, outcomes: [...x.outcomes.filter((o) => now - o.at < UI.toastMs), { text, at: now, undo, ...(o.note === undefined ? {} : { note: o.note }), ...(o.fault === undefined ? {} : { fault: o.fault }), ...(o.card === undefined ? {} : { card: o.card }), ...(o.short === undefined ? {} : { short: o.short }) }] }));
  painter.schedule();
  // The painter is woken once, when this card's own clock runs out — and **the clock is woken with it**:
  // `pace()` stops the tick entirely while nothing is running, so a repaint alone drew the same frame from the
  // same stale `now` and the card sat there for good (found by driving it, R27).
  setTimeout(() => {
    const expiredAt = nowOf(s.props);
    s.set({ now: expiredAt });
    // Reduced motion rounds the frame's live clock down to a second. Remove expired entries here as well,
    // so an idle hint cannot survive its only wake-up because that rounded clock is still behind its deadline.
    s.setExtra((x) => ({ ...x, outcomes: x.outcomes.filter((out) => expiredAt - out.at < UI.toastMs) }));
    painter.schedule();
  }, UI.toastMs).unref();
};

export type Say = ReturnType<typeof createSay>;

/** A command whose answer is a toast (pass 4 §2). `ui/state.ts` has already kept it out of the transcript; this
 *  is where it is actually said, and it is the other half of that decision — the two are one change and they
 *  read as one only when they name each other.
 *
 *  **An answer is quiet on the cockpit and loud in reader mode**, for one reason: `say`'s note is the
 *  transcript's copy and the corner is the cockpit's, and a screen reader has no corner — `reader.ts` draws
 *  linear text and no toasts at all, so quieting it there would answer `/pause` with silence. A *refusal* is
 *  quiet in both, because the transcript keeps that one for everybody now (row 7, below).
 *
 *  It reads the reducer's own `quiet` rather than taking a second reading of `turn.started`: one owner decides
 *  which turns are corner turns (R7). And it runs **before** the reducers, because the reducer is what clears
 *  `quiet` — a turn that fails clears it on the very event the corner is supposed to say, and read afterwards
 *  the refusal was said nowhere at all (found by driving it, `outcomes.test.ts`). */
export const cornerSaid = (s: Session, e: Stamped, o: { readonly say: Say; readonly reader: boolean }): void => {
  if (e.type !== 'turn.delta' && e.type !== 'turn.error') return;
  const quiet = quietedTurn(s.state().screen, e.turnId);
  if (quiet === null) return;
  const only = o.reader ? {} : { quiet: true as const };
  // **A refusal is always said**, whatever the surface: a quiet turn that failed and said nothing anywhere is
  // the worst of both. A successful answer reaches the corner only where the corner *is* the surface — for a
  // pane, a modal or a card the surface carries it, and a toast beside it is the paragraph over again (E81).
  //
  // Quiet in **both** modes since 2026-09-22 row 7, which is the one line reader mode no longer needs to be
  // loud for: the reducer keeps a refusal in the conversation now, for every client, so the note this would
  // add is the same sentence a second time. The ok answer below is still the corner's alone, and so is still
  // said aloud where there is no corner.
  if (e.type === 'turn.error') o.say(e.moved === true ? e.message : `rejected: ${e.message}`, '', { quiet: true, fault: e.fault });
  // …and a command still running when it answered (`TAKEN`, a merge taken for later) has done nothing `^Z` could take back.
  else if (quiet.corner) o.say(e.text, e.text.endsWith(TAKEN) ? '' : quiet.undo, only);
};


/** The one line the corner says when a worker needs you or has stopped (T18 row 5): the task and the word —
 *  a card's own words stay on the card, which is the surface for them and can be hidden (§6), so the corner
 *  never keeps saying what Esc put away — and a failure's message, which has no other corner. The message goes
 *  whole: the failure's glass card reads it into what, why and what to do, and keeps itself short (task row 117,
 *  `fault-card.ts`); a message cut at sixty characters was one no reading could make sense of. Null for every
 *  other event. `from`: the repo that asks, where it is not the one this window is on. */
export const attentionLine = (e: Stamped, from = ''): { readonly text: string; readonly note: 'fail' | 'info'; readonly fault?: Fault | undefined; /** The card it names. */ readonly card?: string; readonly short?: string } | null => {
  const by = from === '' ? '' : ` in ${from}`;
  if (e.type === 'question.asked' && e.taskId !== undefined) return { text: `#${e.taskId}${by} asks a question`, short: `#${e.taskId}${by} asks`, note: 'info', card: e.questionId };
  if (e.type === 'permission.request') return { text: `#${e.taskId}${by} asks for permission`, short: `#${e.taskId}${by} asks`, note: 'info', card: e.requestId };
  // A stop you made is no failure (T66 row 2): what you did answers in its own words, and the row says `stopped` — a red
  // `✕ failed · killed by you` sat over a switch's own answer (the owner's "3 vertical ugly errors", task row 113).
  return e.type === 'task.failed' && stoppedBy(e.message) === null ? { text: taskFailed(e.taskId, e.message), note: 'fail', fault: e.fault } : null;
};

/** Agents whose CLI read its colours once (codex: no new question, ever) keep the old look until they start again. */
const keptColours = (n: number): string => (n === 1 ? '1 running agent keeps its old colours until it restarts' : `${String(n)} running agents keep their old colours until they restart`);

/** What the corner says of an event on its own: a misfiled task, and a card landing on a worker or a worker
 *  failing (T18 row 5) while its pane pulses (`motion.ts moved`) — quiet, because the card is its own surface
 *  and the failure is already the row's line. And the agents a theme switch leaves on their old colours (row 90),
 *  said in both places: the corner, and the conversation that keeps it. */
export const cornerNamed = (s: Pick<Session, 'state'>, e: Stamped, say: Say): void => {
  if (e.type === 'task.alert' && e.kind === 'misfiled') say(`#${e.taskId} ${e.detail}`);
  const { attached, extra } = s.state();
  const named = attentionLine(e, isHere(attached.folder, e.repo) ? '' : repoCalled(e.repo, extra.repos));
  if (named !== null) say(named.text, '', { quiet: true, note: named.note, fault: named.fault, card: named.card, short: named.short });
  if (e.type === 'theme.changed' && e.kept !== undefined) say(keptColours(e.kept));
};

/** A card answered takes its line out of the corner: it would name a wait that is over, on top of the conversation. */
export const cornerAnswered = (s: Session, e: Stamped): void => {
  if (e.type === 'question.answered') s.setExtra((x) => (x.outcomes.some((o) => o.card === e.questionId) ? { ...x, outcomes: x.outcomes.filter((o) => o.card !== e.questionId) } : x));
};

/** Calls whose answer is already on screen: a turn's reaches the conversation off the bus, and the dial's is the
 *  bar and the dial dialog themselves — saying `full-auto` again for every step of ⇧⇥ stacked a card in the
 *  corner and a line in the transcript per step (the owner, 2026-09-16). A choice in the settings dialog is the
 *  same: the dialog shows the new value where the old one was, and a refusal is still said. */
const SHOWN: ReadonlySet<string> = new Set(['turn.run', 'profile.set', 'settings.set']);

/** What the corner says for an ok: `said`, the caller's own line — a card's `allowed, and remembered`, spoken once
 *  the daemon has answered ok and not before, since said on the keypress it stood beside `rejected: no such
 *  question` for the same key (#79, 2026-09-20) — else a string the daemon answered with. */
const spoken = (method: string, value: unknown, said: string | undefined): string | null => said ?? (typeof value === 'string' && value !== '' && !SHOWN.has(method) ? value : null);

/** One call to the daemon, its answer said in the corner: the refusal alone when it refused. `refused` is the
 *  one caller that has something to undo when it did — the card a client closed on sending its answer (row 10) —
 *  and true when it said its own line instead: an answer the socket took down is held, not rejected. */
export const createCall = (client: Pick<Client, 'call'>, say: Say, refused?: (method: string, params: unknown, error: string, said?: string) => boolean) => (method: string, params?: unknown, said?: string): void => {
  void client.call(method, params).then((r) => {
    // A turn's failure reaches the conversation as `turn.error` off the bus; saying it again as `rejected:` was
    // the two-line error the owner saw. The two turn.run refusals the bus does not carry are still said — and a
    // socket that died under the line is one (T36): the line was echoed, the daemon may never have read it,
    // and nothing else on the screen says so.
    if (!r.ok) {
      if (refused?.(method, params, r.error, said) === true) return;
      // A settings choice refused leaves the value as it was, and says so, as the coding CLIs do: "…, so nothing changed".
      if (!saidOnTheBus(method, r.error)) say(method === 'settings.set' ? `Couldn’t save that setting, so nothing changed: ${r.error}` : `rejected: ${r.error}`, '', FAILED);
      return;
    }
    const line = spoken(method, r.value, said);
    if (line !== null) say(line, method === 'task.merge' ? 'the merge' : '');
  });
};
