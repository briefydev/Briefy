// **Your next line, guessed** (task row 96): after each answer on your screen, one call outside the conversation asks
// what you will type next, and the composer draws it dim — Tab takes it, Enter sends it (`ui/offer.ts guessOf`). One
// subscriber on the bus (R16): it reads the turns as they go by, and nothing that runs a turn has to know it exists.
//
// - **Shown only when sure** (`/suggest sure`, the default): the guess must clear the confidence the replay of your own
//   lines measured (`suggest-prompt.ts SURE`), and after `UNUSED` guesses in a row you did not take, only one turn in
//   `EVERY` is guessed until you take one — the reference CLI's own back-off, read off its program (2.1.294).
// - **Every guess** (`/suggest every`): a chat path that guesses by itself is heard instead (`front-session.ts`), and
//   this makes none for it; on any other path this one's guess is shown whatever its confidence.
// - **Never under a card** — the composer is the card's then — and never before you have typed a line here.
import { log } from '../core/log.js';
import { boardText } from '../tools/board.js';
import type { EventBus, Stamped } from '../core/events.js';
import type { Store } from '../memory/store.js';
import type { Once } from './answerer.js';
import type { Asker } from './ask.js';
import { foldPast, NO_PAST, PAST_READ, PAST_ROWS, plain, type Past } from './suggest-past.js';
import { fitLine, guessPrompt, phraseKeys, readGuess, SURE } from './suggest-prompt.js';
import type { SuggestMode } from './suggest-mode.js';
import { sinceStart } from './chat-start.js';
import { err, ok, type Result } from '../core/result.js';
import type { ToolContext } from '../tools/types.js';
import { recordingFor, recordingTurn } from '../tools/turn-records.js';

export type SuggestDeps = {
  readonly bus: Pick<EventBus, 'subscribe' | 'emit'>;
  readonly store: Pick<Store, 'recent' | 'tasks' | 'goals' | 'events'>;
  /** One call outside the conversation, on a session with no tools (`front.ts sealed`). */
  readonly door: Once;
  readonly asker: Pick<Asker, 'pending'>;
  readonly mode: () => SuggestMode;
  /** The folder whose past is read: its conversation starts no earlier than the folder (task row 110). */
  readonly folder: string;
};

const GUESS_TOKENS = 200;
const GUESS_MS = 30_000;
/** The reference CLI's back-off: this many shown and not taken in a row, then one turn in `EVERY` (2.1.294). */
const UNUSED = 20;
const EVERY = 10;
const YOURS: ReadonlySet<string> = new Set(['chat', 'command', 'task', 'memory']);

type State = {
  past: Past;
  /** The newest turn started: a guess that comes back for an older one is dropped. */
  latest: string;
  /** The guess on screen now, if any: what your next line is compared with. */
  shown: { readonly turnId: string; readonly line: string } | null;
  /** Guesses shown and not taken, in a row; and turns passed over since the back-off began. */
  unused: number;
  passed: number;
  /** The chat path has guessed by itself since it was chosen: `every` shows that and makes none. */
  guesses: boolean;
  /** The guess this subscriber is emitting now, so its own event is told from the path's. */
  mine: string | null;
  recorded: { readonly turnId: string; readonly guess: Guessed } | null;
};

const recorders = new WeakMap<SuggestDeps['bus'], (turnId: string, line: string, confidence: number, after: string) => Result<string, string>>();

/** The shared tool submits to this subscriber's state; it never emits an unchecked display event. */
export const recordSuggestion = (ctx: ToolContext, input: { readonly line: string; readonly sure: number }): Result<string, string> => {
  const recorded = recordingFor(ctx, 'suggest_next');
  if (!recorded.ok) return recorded;
  const record = recorders.get(ctx.bus);
  return record === undefined ? err('suggestions are not available in this chat') : record(ctx.turnId, input.line.trim(), input.sure, recorded.value.after);
};

/** Your line, read against the guess that was on screen: taken ends the back-off, anything else adds to it. */
const answered = (s: State, input: string): void => {
  if (s.shown === null) return;
  s.unused = plain(input) === plain(s.shown.line) ? 0 : s.unused + 1;
  if (s.unused === 0) s.passed = 0;
  s.shown = null;
};

/** One event onto the state; the turn whose answer just finished, where this event finished one. */
const apply = (s: State, e: Stamped): string | null => {
  if (e.type === 'front.selected') s.guesses = false;
  if (e.type === 'front.suggested') {
    if (s.mine !== e.turnId) s.guesses = true;
    s.shown = { turnId: e.turnId, line: e.line };
  }
  if (e.type === 'turn.started') {
    s.latest = e.turnId;
    if (YOURS.has(e.kind)) answered(s, e.input);
  }
  const finished = e.type === 'turn.done' && s.past.open?.turnId === e.turnId ? e.turnId : null;
  s.past = foldPast(s.past, e);
  return finished;
};

/** Whether this turn is passed over by the back-off: one in `EVERY` is guessed while you are not taking them. */
const backedOff = (s: State): boolean => {
  if (s.unused < UNUSED) return false;
  s.passed += 1;
  return s.passed % EVERY !== 0;
};

/** Whether this answer is guessed after at all: not off, no card up, a line of yours before it, and — on `every` — no
 *  guess of the path's own coming; on `sure`, not a turn the back-off passes over. */
const guessing = (d: SuggestDeps, s: State, mode: SuggestMode): boolean => {
  if (mode === 'off' || d.asker.pending().length > 0 || s.past.lines.length === 0 || s.past.said === '') return false;
  return mode === 'every' ? !s.guesses : !backedOff(s);
};

/** **One guess**: the prompt put to the door, the reply read, and whether its line may be shown at all and is sure —
 *  what every guess is, here and in the replay of your own past (E166). Null where the door did not answer. */
export type Guessed = { readonly line: string; readonly confidence: number; readonly fits: boolean; readonly sure: boolean };
export const guessed = async (door: Once, o: { readonly past: Past; readonly said: string; readonly board: string }): Promise<Guessed | null> => {
  const reply = await door(guessPrompt(o), GUESS_TOKENS, GUESS_MS);
  if (!reply.ok) return null;
  const guess = readGuess(reply.value);
  return { line: guess.line, confidence: guess.sure, fits: fitLine(guess.line, phraseKeys(o.past)), sure: guess.sure >= SURE };
};

const show = (d: SuggestDeps, s: State, turnId: string, guess: Guessed): void => {
  s.mine = turnId;
  const shown = d.bus.emit({ type: 'front.suggested', turnId, line: guess.line, sure: guess.sure });
  const recording = recordingTurn(d.bus, turnId);
  if (shown === null && recording !== null) recording.failure = 'the suggestion could not be stored';
  s.mine = null;
};

const ask = async (d: SuggestDeps, s: State, turnId: string): Promise<void> => {
  const mode = d.mode();
  if (!guessing(d, s, mode)) return;
  const recording = recordingTurn(d.bus, turnId);
  const guess = recording === null
    ? await guessed(d.door, { past: s.past, said: s.past.said, board: boardText(d.store, { all: false }) })
    : s.recorded?.turnId === turnId ? s.recorded.guess : null;
  if (guess === null || s.latest !== turnId || !guess.fits || (mode === 'sure' && !guess.sure)) return;
  show(d, s, turnId, guess);
};

/** The past, read from this folder's own rows where its conversation starts (task row 104). */
const readPast = (d: SuggestDeps, s: State): void => {
  s.past = NO_PAST;
  s.recorded = null;
  const read = d.store.recent([...PAST_ROWS, 'front.suggested'], PAST_READ, undefined, sinceStart(d.store, d.folder));
  for (const e of read.ok ? read.value : []) apply(s, e);
  s.guesses = false;
};

/** The guesser, its past read from this folder's own rows once, then kept by the bus. */
export const createSuggester = (d: SuggestDeps): { readonly stop: () => void } => {
  const s: State = { past: NO_PAST, latest: '', shown: null, unused: 0, passed: 0, guesses: false, mine: null, recorded: null };
  readPast(d, s);
  const record = (turnId: string, line: string, confidence: number, after: string): Result<string, string> => {
    if (s.latest !== turnId || s.past.open?.turnId !== turnId) return err('this suggestion turn has ended');
    if (line === '') { s.recorded = null; return ok(`No suggestion. ${after}`); }
    if (!fitLine(line, phraseKeys(s.past))) return err('this line does not fit a suggestion');
    s.recorded = { turnId, guess: { line, confidence, fits: true, sure: confidence >= SURE } };
    return ok(`Suggestion recorded; display rules apply when this turn ends. ${after}`);
  };
  recorders.set(d.bus, record);
  const stop = d.bus.subscribe((e) => {
    // A conversation started again is guessed from again; one put back is read back (task row 104).
    if (e.type === 'chat.cleared' || e.type === 'chat.restored') {
      readPast(d, s);
      return;
    }
    // Only an answer on your screen finishes one (`suggest-past.ts`): the model's to your line, or its report of news.
    const finished = apply(s, e);
    if (finished !== null) void ask(d, s, finished).catch((cause: unknown) => { log(`the guess at the next line failed: ${String(cause)}`); });
  });
  return { stop: () => { stop(); if (recorders.get(d.bus) === record) recorders.delete(d.bus); } };
};
