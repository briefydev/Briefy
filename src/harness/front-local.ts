import { answersCard } from './ask.js';
import { cardsWaitLine } from './tell-card.js';
import type { FrontOptions } from './front.js';
import type { Door } from '../core/relay.js';
// A turn answered without a model (R1): memory and slash lines, a task filed through `+`, a line nobody can parse, the
// daemon's routine news. Out of `front.ts` for size (R6), whole: the turn's events, its refusal, and the answer.
import type { EventBus, NewsAbout } from '../core/events.js';
import { faultIn, withFault } from '../core/fault.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { EMPTY_USAGE, type Spoken } from '../providers/types.js';
import { EVENT_PREFIX, turnKey } from './front-state.js';
import type { Answer } from './front-commands.js';
import { startedOf } from '../core/turn-started.js';
import type { TurnResult } from './turn.js';

/** Memory and slash turns never touch a model: the curator or a fixed reply answers in microseconds (R1). */
type Local = { readonly kind: 'memory' | 'command' | 'task' | 'unknown' | 'event'; readonly input: string; /** The sender's name for the line, where its words are not as typed. */ readonly ref?: string | undefined; /** Who sent it, when not the person's own composer (`front-actions.ts lineFrom`). */ readonly from?: string; /** On a turn of news, what each line is about. */ readonly news?: readonly NewsAbout[]; readonly answer: () => Promise<Answer> | Answer };

/** What a local turn answered, in the two words the wire has always had for it. A plain string is an answer;
 *  a `Result` is a command that may have refused (`front-commands.ts Answer`). */
export const saidIn = (a: Answer): Result<string, string> => (typeof a === 'string' ? ok(a) : a);

/** The same promise `settled` keeps for a model turn: a throw closes the turn on the bus, or the client stays
 *  busy forever: when a delegated task throws, Escape's cancel has nothing in flight to abort. Takes only
 *  the bus it uses, not the whole session, so the guarantee is testable on its own (as `settled` already is). */
export const local = async (o: { readonly bus: EventBus }, turnId: string, l: Local): Promise<Result<TurnResult, string>> => {
  const started = performance.now();
  if (l.ref !== undefined) o.bus.emit({ type: 'turn.doing', turnId, text: '', before: true, ref: l.ref }); o.bus.emit({ ...startedOf({ turnId, kind: l.kind, input: l.input, ...(l.from === undefined ? {} : { from: l.from }) }), ...(l.news === undefined ? {} : { news: [...l.news] }) });
  const answered = await tryCatch(() => Promise.resolve(l.answer()));
  // **A command that refused is a turn that did not work** (2026-09-22 row 7). The bus has had two words for
  // this all along and only ever used the second for a throw: `turn.delta` is an answer, `turn.error` is one
  // that never happened. Handed down as ordinary answer text a refusal is indistinguishable from a merge that
  // landed — and the client, which draws a `/merge` in a corner that expires in `UI.toastMs`, had nothing to
  // tell them apart by. It drew the failed merge with the same ok-coloured dot, offered `^Z undoes the merge`
  // over an event tail whose last merge was somebody else's, and threw the whole line away three seconds later.
  const said = answered.ok ? saidIn(answered.value) : err(answered.error.message);
  if (!said.ok) {
    o.bus.emit({ type: 'turn.error', turnId, message: said.error, ...withFault(faultIn(said)) });
    return said;
  }
  const text = said.value;
  o.bus.emit({ type: 'turn.delta', turnId, text });
  const totalMs = performance.now() - started;
  o.bus.emit({ type: 'turn.done', turnId, usage: EMPTY_USAGE, ttftMs: totalMs, totalMs });
  return ok({ text, finish: 'stop', usage: EMPTY_USAGE, messages: [], ttftMs: totalMs, totalMs });
};

/** A turn the chat's CLI began on its own, while it is open: its own stop, and its end. */
export type CliTurn = { readonly stop: () => boolean; readonly done: Promise<unknown> };
/** **A turn the chat's CLI began on its own**, shown as the daemon's news from its first content to its words, its failure
 *  or its stop. `open` holds it by id until it ends, so a stop names it and the chat's idle waits for it; it is settled
 *  whatever the bus does, since a store that cannot keep its end has nobody left to tell. */
export const cliTurn = (o: { readonly bus: EventBus }, next: () => string, open: Map<string, CliTurn>): Spoken => (stop) => {
  const turnId = next(), end = Promise.withResolvers<Answer>();
  const done = local(o, turnId, { kind: 'event', input: `${EVENT_PREFIX}the chat's CLI ran a turn of its own`, answer: () => end.promise }).catch(() => undefined).finally(() => open.delete(turnId));
  open.set(turnId, { stop, done });
  return (e) => { end.resolve('words' in e ? e.words : err('failed' in e ? e.failed : 'stopped')); };
};

/** **Whose a card is**: the command of the CLI's own at work (`own`, its id the key its end takes the card down by), under
 *  its turn where one is shown, else marked as not the waiting line's; with none at work, the front's turn. */
export const cardOwner = (own: string | null, open: ReadonlyMap<string, CliTurn>, turnId: string): { readonly turnId: string; readonly stopsWithTurn: string; readonly cliOwn?: true } =>
  own === null ? { turnId, stopsWithTurn: turnKey(turnId) } : { turnId: [...open.keys()].at(-1) ?? turnId, stopsWithTurn: own, ...(open.size === 0 ? { cliOwn: true } : {}) };

/** A line answered without a model: one that is a waiting card's own answer — the cards', never a turn (row 41,
 *  `tell-card.ts cardsWaitLine`). Null for every other: its words are the model's, which holds the same state. */
export const answeredHere = (o: { readonly asker: Pick<FrontOptions['asker'], 'here'> }, input: string): string | null => {
  const waiting = o.asker.here();
  return waiting.some((card) => answersCard(card, input)) ? cardsWaitLine(waiting) : null;
};

/** Where a turn was typed; a caller that does not say is at this machine. */
export const doorOf = (opts?: { readonly door?: Door }): Door => opts?.door ?? 'here';
