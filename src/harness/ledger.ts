// **What this conversation decided, kept every turn** (the owner, 2026-10-17: "I want briefy to manage its chat smarter
// than you"): a ledger per folder of each answer and decision of yours in your own words, each thing Briefy said it
// would do, and each fact you stated about your setup or plans — with its date, its turn and where it stands. One
// subscriber on the bus (R16), as the guess at your next line is: nothing that runs a turn has to know it exists.
//
// - **Free where it is already structured**: a card's answer (a plan or a permission is an approval), a command typed
//   with what it acts on, a line filed as a task, a goal planned — and the task or goal landing, or being dropped,
//   settles the promise. No model reads any of these.
// - **One cheap call on a chat line** (`ledger-read.ts`), on the cheapest rung, inside a day's budget.
// - **Kept beside the transcript**: its rows are events in the folder's own stream, read back from where its
//   conversation starts (`chat-start.ts`), so `/clear` starts it again and `^Z` puts it back. It is this
//   conversation's working state: a standing rule still goes to memory as today, and nothing here becomes one.
import { commandNamed } from '../core/commands.js';
import { goalWasDropped, MASKED, type EventBus, type Stamped, type TurnKind } from '../core/events.js';
import { log } from '../core/log.js';
import type { Store } from '../memory/store.js';
import type { Once } from './answerer.js';
import { ownAnswer } from './ask.js';
import { sinceStart } from './chat-start.js';
import { chatsToday, LEDGER, readTurn, type Spent } from './ledger-read.js';

type Noted = Extract<Stamped, { type: 'ledger.noted' }>;
export type LedgerItem = Omit<Noted, 'type' | 'seq' | 'repo'> & {
  readonly id: number;
  readonly status: 'open' | 'done' | 'dropped' | 'struck' | 'superseded';
  /** The later item that took this one's place, where it was superseded. */
  readonly by: number | null;
  /** The seq of the row that closed it; 0 while it is open. */
  readonly mark: number;
};

export type LedgerDeps = {
  readonly bus: Pick<EventBus, 'subscribe' | 'emit'>;
  readonly store: Pick<Store, 'recent'>;
  /** One call outside the conversation, on the cheapest rung (`front.ts goal.quick`). */
  readonly door: Once;
  /** The folder whose conversation this is: its ledger starts where its chat does. */
  readonly folder: string;
  readonly now?: () => number;
};

const ROWS: readonly string[] = ['ledger.noted', 'ledger.marked'];

/** One ledger row onto the items: a noted one is open, its seq its id, but not a command's that no longer acts (an old `/key <key>`); a marked one is settled. */
const foldLedger = (items: readonly LedgerItem[], e: Stamped): readonly LedgerItem[] => {
  if (e.type === 'ledger.noted') return e.from === 'command' && !acts(e.words) ? items : [...items, { id: e.seq, at: e.at, kind: e.kind, words: e.words, about: e.about, turn: e.turn, from: e.from, ref: e.ref, status: 'open', by: null, mark: 0 }];
  if (e.type !== 'ledger.marked') return items;
  return items.map((i) => (i.id === e.item && i.status === 'open' ? { ...i, status: e.status, by: e.by, mark: e.seq } : i));
};

/** The folder's ledger, read off its own rows from where its conversation starts. */
export const ledgerOf = (store: Pick<Store, 'recent'>, folder: string): readonly LedgerItem[] => {
  const read = store.recent(ROWS, LEDGER.read, undefined, sinceStart(store, folder));
  return (read.ok ? read.value : []).reduce(foldLedger, []);
};

/** A turn of yours while it runs: your line and Briefy's answer, by the seq it started at. */
type Turn = { readonly seq: number; readonly turnId: string; readonly kind: TurnKind; input: string; said: string };
type Card = { readonly text: string; readonly approval: boolean; readonly secret: boolean };
type State = { items: readonly LedgerItem[]; turn: Turn | null; last: number; readonly cards: Map<string, Card>; readonly spent: Spent };

type Note = Omit<Noted, 'type' | 'seq' | 'at' | 'repo'>;
const note = (d: LedgerDeps, n: Note): Stamped | null => d.bus.emit({ type: 'ledger.noted', ...n });

/** A command is a decision when it acts: one that only shows is not, nor a bare one that takes words and shows its value. */
const acts = (input: string): boolean => {
  const [name = '', ...rest] = input.trim().split(/\s+/u);
  const c = commandNamed(name);
  return c !== null && c.reads !== true && (rest.length > 0 || c.args === '');
};

type Settled = { readonly from: 'task' | 'goal'; readonly ref: string; readonly status: 'done' | 'dropped' };

/** The task or goal an event lands or drops, if it does one. */
const landed = (e: Stamped): Settled | null => {
  if (e.type === 'task.done' || e.type === 'task.merged') return { from: 'task', ref: e.taskId, status: 'done' };
  if (e.type === 'task.dismissed') return { from: 'task', ref: e.taskId, status: 'dropped' };
  if (e.type === 'goal.done' || e.type === 'goal.merged') return { from: 'goal', ref: e.goalId, status: 'done' };
  if (goalWasDropped(e)) return { from: 'goal', ref: e.goalId, status: 'dropped' };
  return null;
};

/** A promise settled by its task or goal landing, or being dropped. */
const settle = (d: LedgerDeps, s: State, e: Stamped): void => {
  const l = landed(e);
  if (l === null) return;
  for (const i of s.items.filter((x) => x.from === l.from && x.ref === l.ref && x.status === 'open')) d.bus.emit({ type: 'ledger.marked', item: i.id, status: l.status, by: null });
};

type Answered = Extract<Stamped, { type: 'question.answered' }>;

/** A card closed by your answer: a decision in your words, about what it asked. A password, a card nobody answered and
 *  one Briefy closed itself — a sign-in ending, a repo leaving shadow — are not (only your door says `by: 'owner'`). */
const answered = (d: LedgerDeps, s: State, e: Answered): void => {
  const card = s.cards.get(e.questionId);
  s.cards.delete(e.questionId);
  if (card === undefined || card.secret || e.by !== 'owner' || e.answer === MASKED || !ownAnswer(e.answer)) return;
  note(d, { kind: 'decision', words: e.answer, about: card.text, turn: s.last, from: card.approval ? 'approval' : 'card', ref: '' });
};

/** A turn of yours ended: a command that acts is a decision, and a chat line is read once for the rest. */
const ended = (d: LedgerDeps, s: State, t: Turn): void => {
  if (t.kind === 'command' && acts(t.input)) note(d, { kind: 'decision', words: t.input.trim(), about: '', turn: t.seq, from: 'command', ref: '' });
  if (t.kind !== 'chat') return;
  void readTurn({ ...d, now: d.now ?? Date.now }, s.spent, s.items, t).catch((cause: unknown) => {
    log(`the ledger could not read a chat turn: ${String(cause)}`);
  });
};

const turnOf = (s: State, e: Stamped): void => {
  if (e.type === 'turn.started') {
    s.last = e.seq;
    // Your memory lines go to memory as today; the daemon's news is not yours. Neither is a turn of yours — and
    // neither ends one: a line that files a task has the task's news start inside its own turn, and dropping the open
    // turn there lost every such line's record at its end (the live room, 2026-11-26).
    if (e.kind !== 'event' && e.kind !== 'memory') s.turn = { seq: e.seq, turnId: e.turnId, kind: e.kind, input: e.input, said: '' };
  }
  if (s.turn === null || !('turnId' in e) || e.turnId !== s.turn.turnId) return;
  if (e.type === 'turn.delta') s.turn.said = `${s.turn.said}${e.text}`.slice(0, LEDGER.saidChars);
  if (e.type === 'turn.steered') s.turn.input = `${s.turn.input}\n${e.input}`;
};

/** The work a line made: a line of yours compiled into a task, or a goal planned, is a promise until it lands. */
const filed = (d: LedgerDeps, s: State, e: Stamped): void => {
  if (e.type === 'task.created' && e.compiled !== null) note(d, { kind: 'commitment', words: e.brief, about: '', turn: s.last, from: 'task', ref: e.taskId });
  if (e.type === 'goal.planned' && !s.items.some((i) => i.from === 'goal' && i.ref === e.goalId)) note(d, { kind: 'commitment', words: e.line, about: '', turn: s.last, from: 'goal', ref: e.goalId });
};

/** Your turn, finished by `e` if it is its end: only one that answered is read. */
const endOf = (d: LedgerDeps, s: State, e: Stamped): void => {
  const t = s.turn;
  if (t === null || !('turnId' in e) || e.turnId !== t.turnId || (e.type !== 'turn.done' && e.type !== 'turn.error')) return;
  s.turn = null;
  if (e.type === 'turn.done') ended(d, s, t);
};

/** A conversation started again keeps a ledger again; one put back has its own back. */
const restarted = (d: LedgerDeps, s: State, e: Stamped): boolean => {
  if (e.type !== 'chat.cleared' && e.type !== 'chat.restored') return false;
  s.items = ledgerOf(d.store, d.folder);
  s.turn = null;
  return true;
};

const apply = (d: LedgerDeps, s: State, e: Stamped): void => {
  if (restarted(d, s, e)) return;
  if (e.type === 'ledger.noted' || e.type === 'ledger.marked') s.items = foldLedger(s.items, e);
  if (e.type === 'question.asked') s.cards.set(e.questionId, { text: e.text, approval: e.kind === 'plan' || e.kind === 'permission', secret: e.secret === true });
  if (e.type === 'question.answered') answered(d, s, e);
  turnOf(s, e);
  filed(d, s, e);
  settle(d, s, e);
  endOf(d, s, e);
};

/** The ledger, read from this folder's own rows once, then kept by the bus. */
export const createLedger = (d: LedgerDeps): { readonly stop: () => void } => {
  const now = d.now ?? Date.now;
  const s: State = { items: ledgerOf(d.store, d.folder), turn: null, last: 0, cards: new Map(), spent: chatsToday(d.store, now()) };
  const stop = d.bus.subscribe((e) => { apply(d, s, e); });
  return { stop };
};
