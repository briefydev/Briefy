// The front's status row (T19 rows 1, 4, 6; task rows 81, 94, 98, 100): the one row that lives through the chat's turn,
// directly over the composer, and settles into its `✳ … done` line in the same place. It says what is true now — the
// answer being written, the tool out in its own sentence, the model's own words for what it does, a card that holds
// the turn — and before any of those, how the thinking goes (task row 98; the owner, of a row that read `thinking 3s`
// for the whole wait: "take inspiration from [the other CLI] and build something better of our own"). The other CLI
// picks one of 187 made-up verbs a turn ("Noodling…"); this row keeps to what the model's stream said: the vendor's own
// estimate counts up while a thought runs, what the thought is about where the vendor names it, the answer carries what
// the thought took, and a stretch whose estimates stop says how long it has been quiet. Words that went deeper with the
// clock alone are gone (the owner, 2026-12-16: the row said `Deep in thought` for 7 min 41 s, and "a person cannot tell
// thinking from stuck"): a path whose vendor says nothing while it thinks says `thinking` and its clock.
//
// **Every step its own words** (task row 100; the owner: "i see it always says only thinking … make user feel briefy is
// alive in every step"). The owner's 49 s turn read `thinking` for 19 s across five gaps between its calls. Now the
// call the model is writing is said from its first byte — `changing notes.md   5 lines` while the change streams in —
// and an answer that is back is read in its own words — `reading the matches`, `checking the change` — until the model
// says or does more. New words come in the way SwiftUI brings in a changed view: from the
// dim step to the lit one over two ticks, and a count rolls up to a new estimate instead of jumping to it.
import { cellsWide, clipWords } from './paint/lay.js';
import { clockDue } from './paint/living.js';
import { movingClock, movingStar, sweptWord } from './paint/moving.js';
import { c, type Cell, type Ink, type Row } from './paint/model.js';
import { kOf, shortClock } from './paint/units.js';
import { doingRow, liveWords, MARGIN, wordOf, type Doing } from './screens/chat.js';
import { heardSince } from './screens/live-fact.js';
import { callPlan, type CallPlan } from './screens/call-rows.js';
import { callDoing, LINE_SENT, LINE_WAITS, verbOf } from './doing-words.js';
import type { ConversationInput } from './conversation.js';
import type { SentLine } from './live-line.js';
import type { Keyed } from './state.js';
import { open, streamingCells, THOUGHT_SHOWN_MS } from './thinking.js';

/** What the working row says a tool is doing, before it is the whole argument. */
const COMMAND_CHARS = 40;
const THINKING = 'thinking';
/** The hint bar's own gap between chords, as the working row spaces its instruments. */
const GAP = ' '.repeat(MARGIN);
/** What the status row spends beside its words: the glyph and its space, the space before the clock, the gap before
 *  the hint. */
const GLYPH_CELLS = 2;
const STATUS_CHROME = GLYPH_CELLS + 1 + MARGIN;
/** New words come in from the dim step, a living tick in each (`engine/loop.ts`, 125 ms): `t4`, `t3`, then lit. */
const FADE_IN: readonly Ink[] = ['t4', 't3'];
const FADE_STEP_MS = 125;

type Result = Extract<Keyed, { kind: 'result' }>;
type Call = Extract<Keyed, { kind: 'call' }>;

/** The newest call still out — of the turn that runs, its answer not back (`call-rows.ts`): parallel calls answer in any
 *  order, and a call of a turn that ended unanswered is never out again. */
const openCall = (lines: readonly Keyed[], plan: CallPlan): Call | null => lines.findLast((l): l is Call => l.kind === 'call' && plan.out.has(l.seq)) ?? null;

/** The answer that came back last, when it is the newest line, and its call: the model reads it now. */
const backFrom = (lines: readonly Keyed[], plan: CallPlan): { readonly result: Result; readonly call: Call | undefined } | null => {
  const last = lines.at(-1);
  return last?.kind === 'result' ? { result: last, call: plan.callOf.get(last.seq) } : null;
};

/** A stretch whose estimates stopped coming: how long since the last, in the worker row's words past its bar (P4). The
 *  estimate comes about a second apart, so half a minute of none is the vendor gone quiet, not a long thought; a
 *  stretch that never had one (the API path asks for none) is never called quiet. */
const quietOf = (i: ConversationInput): string | null => {
  const t = i.screen.thinking;
  return open(t) && t.tokens > 0 ? heardSince(t.heard, i.now) : null;
};

/** Beside the clock: the lines of a change the model is writing (`5 lines`), the vendor's estimate while a stretch is
 *  open and counting (`1.4k tokens`) — a count that stopped gives way to how long it has been quiet — and once it is
 *  closed, what the turn's thinking took (`thought 6s`). Nothing where the vendor said nothing. */
const spendCells = (i: ConversationInput): readonly Cell[] => {
  const t = i.screen.thinking;
  const live = streamingCells({ thinking: t, lines: i.screen.calling?.lines ?? 0, quiet: quietOf(i) !== null, now: i.now, alive: i.alive === true }, 't4');
  if (live.length > 0) return live;
  return !open(t) && t !== null && t.ms >= THOUGHT_SHOWN_MS ? [c('t4', `thought ${shortClock(t.ms)}`)] : [];
};

/** The model's own sentence as a status: its full stop gone, the ellipsis of a thing still under way. */
const said = (text: string): string => `${text.trimEnd().replace(/[.:…]$/u, '')}…`;

/** Words and when they came: a fade reads the second, null where they come with no clock of their own. */
type Saying = { readonly words: string; readonly since: number | null };

/** What the turn says it is doing, when it says anything: the call the model is writing (task row 100) and then the
 *  call out, in its own sentence ("merging g10", task row 81) — one sentence from the call's first byte to its answer —
 *  the answer being written, and what the model said it is doing ("I’ll check the board first"). */
const sayingOf = (i: ConversationInput, plan: CallPlan): Saying | null => {
  const { calling, lines, doing } = i.screen;
  if (calling !== null) return { words: callDoing(calling.name, calling.input), since: calling.since };
  // The words the call was written under go on while it runs: they came in once, when the model began it.
  const out = openCall(lines, plan);
  if (out !== null) return { words: out.doing ?? clipWords(`${verbOf(out.name)} ${out.arg}`, COMMAND_CHARS), since: out.said ?? out.at };
  const last = lines.at(-1);
  if (last?.kind === 'reply' && !last.done) return { words: 'answering', since: null };
  return doing === null ? null : { words: said(doing.text), since: null };
};

/** **What the thought is about**, where its vendor says (Codex's reasoning headings, `codex-heard.ts thinkingStep`): beside
 *  the thinking words while the stretch is open, as the reference CLIs show their thinking notes (the owner, 2026-10-22: the chat sat
 *  58 s on `deep in thought` before it filed a task, t38). Nothing where the vendor named nothing. */
const aboutOf = (i: ConversationInput): string => (open(i.screen.thinking) && i.screen.doing !== null ? ` · ${said(i.screen.doing.text)}` : '');

/** Thinking, and — where the vendor named it — what about. */
const thinkingOf = (i: ConversationInput, o: { readonly elapsed: string; readonly spend: readonly Cell[] }, words: string): Doing => ({ kind: 'thinking', elapsed: o.elapsed, spend: o.spend, verb: `${words}${aboutOf(i)}` });

/** The row's words while nothing is said: the answer just back, read in its own words, else thinking — with beside it
 *  only what the stream said. `thinking` that has stood since your line came in when your line did: a thought opening
 *  under it changes no word, so it brings none in again; one opening after anything else came in when it opened. */
const waitingWords = (i: ConversationInput, plan: CallPlan): { readonly d: Doing; readonly since: number | null } => {
  const elapsed = elapsedOf(i);
  const spend = spendCells(i);
  const t = i.screen.thinking;
  const back = open(t) ? null : backFrom(i.screen.lines, plan);
  if (back !== null) return { d: { kind: 'running', verb: back.result.failed === true ? 'reading the error' : (back.call?.after ?? 'reading the result'), command: '', elapsed, spend }, since: back.result.at };
  return { d: thinkingOf(i, { elapsed, spend }, THINKING), since: i.screen.lines.at(-1)?.kind === 'you' ? i.turnStartedAt : open(t) ? t.since : null };
};

/** The turn's elapsed words, for the room they take; the row draws them as its clock (`clockOf`). */
const elapsedOf = (i: ConversationInput): string => shortClock(i.turnStartedAt === null ? 0 : Math.max(0, i.now - i.turnStartedAt));

/** **The turn's clock**: running between frames while the row moves (`paint/moving.ts`); where it cannot — motion off, a
 *  card holding the turn — plain words, asked for at each second they change. */
const clockOf = (i: ConversationInput, o: { readonly moving: boolean }): Cell | null => (i.turnStartedAt === null ? null : movingClock('t4', { from: i.turnStartedAt, short: true }, { now: i.now, alive: o.moving }));

/** **A line sent whose turn has not started**, said from the moment it leaves: the daemon may be starting, reading the
 *  folder or finishing what the chat was on. The last is known off the daemon's own list of waiting lines, and what else
 *  holds it once the daemon says so (`turn.doing` said before the turn). */
const sentOf = (i: ConversationInput, line: SentLine): { readonly d: Doing; readonly since: number } => {
  const waits = (i.waiting ?? []).some((w) => w.from === undefined && w.input === line.text);
  return { d: { kind: 'running', verb: waits ? LINE_WAITS : (i.screen.doing?.text ?? LINE_SENT), command: '', elapsed: elapsedOf(i), spend: [] }, since: line.at };
};

/** What the front is doing, in words, and since when: what it says it does, or — before any of that, and whenever its
 *  vendor says a thought is open — thinking. Always with the elapsed time, a bare spinner being
 *  one of the seven things the page forbids (E60); the turn's spend is never on it (task row 81), only the thought's. */
const doingOf = (i: ConversationInput): { readonly d: Doing; readonly since: number | null } => {
  const plan = callPlan(i.screen);
  const saying = sayingOf(i, plan);
  if (saying === null || open(i.screen.thinking)) return waitingWords(i, plan);
  return { d: { kind: 'running', verb: saying.words, command: '', elapsed: elapsedOf(i), spend: spendCells(i) }, since: saying.since };
};

/** Briefy's own card holds the turn: the row says so, and the way back once it is hidden — never `thinking … esc
 *  to interrupt` (the owner, 2026-10-08: a click outside hid the card, the row kept thinking, "for some time i was
 *  lost"). Its clock is the card's own: how long it has waited on you, never how long the turn has run, and none where an
 *  older daemon does not say. A worker's card holds that worker, and its pane says the same words (`cockpit-own.ts waitingOn`). */
const waitingOf = (i: ConversationInput, d: Doing): Doing => {
  const card = i.screen.questions.find((q) => q.taskId === undefined);
  return card === undefined ? d : { kind: 'waiting', note: i.cardHidden === card.questionId ? '↵ reopens the card' : 'a card is open', elapsed: card.at === undefined ? '' : shortClock(Math.max(0, i.now - card.at)) };
};

/** The words after the clock, three spaces apart as the hint bar sets its chords: `est 64k · spent 12k` while a goal
 *  with an estimate runs, and how long a thought has been quiet. Nothing else (the design, 2026-10-22): the follow-ups
 *  box over this row says what waits, and the line you type on says the way out, `ctrl+c to stop`. */
const hintOf = (i: ConversationInput, quiet: string | null): string => {
  const estimate = i.estimate === null || i.estimate === undefined ? '' : `est ${kOf(i.estimate.tokens)} · spent ${kOf(i.estimate.spent)}`;
  return [estimate, quiet ?? ''].filter((w) => w !== '').join(GAP);
};

/** The columns the row's own instruments take beside its words: the clock, the thought's cells and their gap. */
const besideWords = (d: Doing): number => {
  const spend = d.kind === 'waiting' ? [] : d.spend;
  return d.elapsed.length + (spend.length === 0 ? 0 : MARGIN + cellsWide(spend));
};

/** A sentence on the status row is cut at a word to leave the clock, the thought and the way out on the row; a thought's
 *  words with what it is about that do not fit are plain `thinking` again, never `thinking…`. */
const fitted = (d: Doing, room: number): Doing => {
  if (d.kind === 'waiting') return d;
  const words = d.kind === 'thinking' && cellsWide([c('t2', wordOf(d))]) > room ? THINKING : wordOf(d);
  return { ...d, verb: clipWords(words, Math.max(1, room)) };
};

/** The ink new words come in with, a step at a time; null once they are lit. Coming in, each step asks for the frame
 *  of the next (task 496). */
const fadeOf = (since: number | null, now: number): Ink | null => {
  if (since === null) return null;
  if (now < since) {
    clockDue(since);
    return null;
  }
  const step = Math.floor((now - since) / FADE_STEP_MS);
  if (step < FADE_IN.length) clockDue(since + (step + 1) * FADE_STEP_MS);
  return FADE_IN[step] ?? null;
};

/** The row's words in the ink they wear now: coming in, or under the sweeping light while motion is on — drawn again
 *  between frames (`paint/moving.ts`) — and still while a thought is quiet, since nothing is coming through it. */
const lit = (row: Row, words: string, o: { readonly now: number; readonly fade: Ink | null; readonly still: boolean }): Row => {
  if (o.fade !== null) return { ...row, cells: row.cells.map((cell) => (cell.text === words ? { ...cell, ink: o.fade ?? cell.ink } : cell)) };
  return o.still ? row : { ...row, cells: sweptWord(row.cells, words, { now: o.now, alive: true }) };
};

/** The row (the same row a worker's pane pins at its foot, `status-row.ts`, R7): `doingRow`'s grammar, the star
 *  breathing, and the words coming in and lit while motion is on. */
const statusRow = (i: ConversationInput, { d, since }: ReturnType<typeof doingOf>): Row => {
  const full = waitingOf(i, d);
  const quiet = full.kind === 'waiting' ? null : quietOf(i);
  const hint = hintOf(i, quiet);
  const alive = i.alive === true;
  const doing = fitted(full, i.width - cellsWide([c('t4', hint)]) - STATUS_CHROME - besideWords(full));
  const clock = clockOf(i, { moving: alive && doing.kind !== 'waiting' });
  const row = doingRow(doing, { glyph: movingStar('accent', { now: i.now, alive }), ...(clock === null ? {} : { clock }), to: i.width, hint });
  if (!alive || doing.kind === 'waiting') return row;
  return lit(row, liveWords(doing), { now: i.now, fade: fadeOf(since, i.now), still: quiet !== null });
};

/** The status row while the front works, or null: the tail's own last row, directly over the composer at the live
 *  end. Not pinned at the foot while you have scrolled back, though a worker's pane pins its own (T18 row 1): a row
 *  that comes and goes at the dock's foot shrinks and grows the window a scrolled-back reader is anchored in, and
 *  E77's drift check reads that as the conversation moving under the pointer (A5). */
export const statusRowOf = (i: ConversationInput): Row | null => {
  if (i.screen.busy) return statusRow(i, doingOf(i));
  const line = i.sent?.[0];
  if (line === undefined) return null;
  // Its own clock, and nothing of the turn before it.
  const own = { ...i, turnStartedAt: line.at, screen: { ...i.screen, thinking: null } };
  return statusRow(own, sentOf(own, line));
};
