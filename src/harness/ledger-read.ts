// **A chat line, read for the ledger** (`ledger.ts`): the one turn kind with nothing structured in it. One call on the
// cheapest rung, inside a day's budget, asks what the line decided or stated and what Briefy said it would do — and
// keeps only what is quoted word for word: a decision or a fact from your line, a promise from Briefy's answer. An id
// it names to settle or replace is kept only where it is an open item of this ledger.
import type { EventBus, Stamped } from '../core/events.js';
import { objectIn } from '../core/json.js';
import { log } from '../core/log.js';
import type { Store } from '../memory/store.js';
import type { Once } from './answerer.js';
import { ledgerOf, type LedgerItem } from './ledger.js';
import { err, ok, type Result } from '../core/result.js';
import { folderKey } from '../core/same-path.js';
import type { ToolContext } from '../tools/types.js';
import { recordingFor, recordingTurn } from '../tools/turn-records.js';

/** The ledger's budget (kept here, as `suggest.ts` keeps its own): card answers, commands, filed work and approvals
 *  cost nothing; a chat turn costs one call on the cheapest rung. */
export const LEDGER = {
  outputTokens: 400, // the reply is a short JSON of quotes and ids, never prose: ~6 items of ~200 chars at 3.5 a token
  callMs: 30_000, // as long as the guess at your next line waits: it is the same small call outside the conversation
  lineChars: 2_000, // of your line the call reads: a pasted page past this is a brief, not a decision
  saidChars: 2_000, // of Briefy's answer it reads: two R24 answers of twelve lines
  openShown: 20, // open decisions and facts it is shown, newest, so a later line can replace one by its id; a promise made in chat is always shown
  itemChars: 200, // of one item's words a prompt quotes; the item itself keeps them whole
  // Of a restarted thread's `FRONT.carryTokens`, the most the ledger takes, so the turns keep the rest: ~70 items.
  carryTokens: 4_000,
  callsPerDay: 150, // the fixed budget: a long day of chat is ~100 lines, and past this the structured items still come
  read: 2_000, // ledger rows read back at boot, newest: a conversation's working state, not the whole history
} as const;

/** The quoted context's budget; mandatory ID lines remain even if they alone exceed it. */
export const LEDGER_CONTEXT_CHARS = 4_000;
const MIN_QUOTE_CHARS = 40;

/** The calls made on the day `day` names (its local midnight). */
export type Spent = { day: number; calls: number };

type ReadDeps = { readonly bus: Pick<EventBus, 'emit'>; readonly door: Once; readonly now: () => number };
type Said = { readonly seq: number; readonly turnId?: string; readonly input: string; readonly said: string };
type Quote = { readonly words: string; readonly replaces: number | null };
type Read = { readonly decisions: readonly Quote[]; readonly facts: readonly Quote[]; readonly commitments: readonly Quote[]; readonly done: readonly number[]; readonly dropped: readonly number[] };

const midnight = (at: number): number => new Date(at).setHours(0, 0, 0, 0);
/** References to the subscriber's existing budget, so tool submissions cannot buy another day's allowance. */
const spending = new WeakMap<Pick<Store, 'recent'>, Spent>();

/** The day's spend at boot: every chat line since midnight was read once, so a restart never buys the day twice. */
export const chatsToday = (store: Pick<Store, 'recent'>, at: number): Spent => {
  const day = midnight(at);
  const read = store.recent(['turn.started'], LEDGER.read, undefined, { at: day });
  const spent = { day, calls: (read.ok ? read.value : []).filter((e) => e.type === 'turn.started' && e.kind === 'chat').length };
  spending.set(store, spent);
  return spent;
};

/** Whether the budget holds one more call today, counting it if so. */
const spend = (s: Spent, at: number): boolean => {
  const day = midnight(at);
  if (day !== s.day) Object.assign(s, { day, calls: 0 });
  if (s.calls >= LEDGER.callsPerDay) return false;
  s.calls += 1;
  return true;
};

const plain = (text: string): string => text.replace(/\s+/gu, ' ').trim();
const clip = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n)}…` : text);

/** An item's words as a prompt quotes them — this one and a restarted thread's carry (`front-session.ts`): a filed
 *  task's whole brief is its promise, and one of them must not take the room of every other item. */
export const quotedWords = (i: LedgerItem, chars: number = LEDGER.itemChars): string => clip(i.words, chars);

const listedItem = (i: LedgerItem, chars: number): string => {
  const label = `#${String(i.id)} ${i.kind}:`;
  return chars === 0 ? label : `${label} ${quotedWords(i, chars)}`;
};
const listed = (open: readonly LedgerItem[], chars: number = LEDGER.itemChars): string => [
  'Open items:',
  ...(open.length === 0 ? ['(none)'] : open.map((i) => listedItem(i, chars))),
].join('\n');

const prompt = (t: Said, open: readonly LedgerItem[]): string =>
  [
    'Keep the ledger of a conversation. From the owner\'s line and the assistant\'s answer below, list:',
    '- decisions: each decision or answer the owner made, quoted word for word from the owner\'s line;',
    '- facts: each fact the owner stated about their setup or plans, quoted word for word from the owner\'s line;',
    '- commitments: each thing the assistant said it would do, quoted word for word from the assistant\'s answer;',
    '- done / dropped: the ids of open items below this turn finished or gave up.',
    'An item that takes the place of an open one names its id in "replaces", else null. Leave out anything not said.',
    'Answer with JSON only: {"decisions":[{"words":"…","replaces":null}],"facts":[],"commitments":[],"done":[],"dropped":[]}',
    '',
    listed(open),
    '',
    `Owner: ${clip(t.input, LEDGER.lineChars)}`,
    `Assistant: ${clip(t.said, LEDGER.saidChars)}`,
  ].join('\n');

const ids = (v: unknown, open: ReadonlySet<number>): readonly number[] => (Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number' && open.has(n)) : []);
/** The quotes that really are in `from`, word for word; a `replaces` that is not an open item is dropped. */
const quotes = (v: unknown, from: string, open: ReadonlySet<number>): readonly Quote[] => {
  if (!Array.isArray(v)) return [];
  const within = plain(from);
  return v.flatMap((q: unknown) => {
    const words: unknown = typeof q === 'object' && q !== null ? Reflect.get(q, 'words') : null;
    const replaces: unknown = typeof q === 'object' && q !== null ? Reflect.get(q, 'replaces') : null;
    if (typeof words !== 'string' || plain(words) === '' || !within.includes(plain(words))) return [];
    return [{ words: plain(words), replaces: typeof replaces === 'number' && open.has(replaces) ? replaces : null }];
  });
};

const readOf = (reply: string, t: Said, open: ReadonlySet<number>): Read | null => {
  const o = objectIn(reply);
  if (typeof o !== 'object' || o === null) return null;
  const at = (k: string): unknown => Reflect.get(o, k);
  const line = clip(t.input, LEDGER.lineChars);
  return { decisions: quotes(at('decisions'), line, open), facts: quotes(at('facts'), line, open), commitments: quotes(at('commitments'), clip(t.said, LEDGER.saidChars), open), done: ids(at('done'), open), dropped: ids(at('dropped'), open) };
};

/** Each quote noted, and the item it replaces marked superseded by it. */
const kept = (d: Pick<ReadDeps, 'bus'>, t: Said, kind: LedgerItem['kind'], qs: readonly Quote[]): boolean => {
  let stored = true;
  for (const q of qs) {
    const noted = d.bus.emit({ type: 'ledger.noted', kind, words: q.words, about: '', turn: t.seq, from: 'chat', ref: '' });
    if (noted === null) return false;
    if (q.replaces !== null && d.bus.emit({ type: 'ledger.marked', item: q.replaces, status: 'superseded', by: noted.seq }) === null) stored = false;
  }
  return stored;
};

/** A promise made in chat: nothing but a later line settles it, as no task or goal landing does. */
const chatPromise = (i: LedgerItem): boolean => i.kind === 'commitment' && i.from === 'chat';

/** The open items a call is shown: every promise made in chat, so none drops out of reach and stays open for good, and
 *  the newest of the rest — decisions and facts never end, and every card answer and command adds one. */
const shown = (items: readonly LedgerItem[]): readonly LedgerItem[] => {
  const open = items.filter((i) => i.status === 'open');
  const newest = new Set(open.filter((i) => !chatPromise(i)).slice(-LEDGER.openShown));
  return open.filter((i) => chatPromise(i) || newest.has(i));
};

/** Share the quote budget without cutting IDs or reordering shown items; omit words if the floor cannot fit.
 *  Legacy reads keep their full quotes. */
export const openLedger = (store: Pick<Store, 'recent'>, folder: string): string => {
  const open = shown(ledgerOf(store, folder));
  if (open.length === 0) return '';
  const labels = listed(open, 0);
  // Reserve a space and possible clipping ellipsis per item as well as the heading and complete ID lines.
  const available = LEDGER_CONTEXT_CHARS - labels.length - ' …'.length * open.length;
  const chars = Math.max(MIN_QUOTE_CHARS, Math.min(LEDGER.itemChars, Math.floor(available / open.length)));
  const context = listed(open, chars);
  return context.length > LEDGER_CONTEXT_CHARS ? labels : context;
};

const count = (read: Read): number => read.decisions.length + read.facts.length + read.commitments.length + read.done.length + read.dropped.length;

/** The same quote/ID acceptance and event writes for both paths. */
const keepRead = (d: Pick<ReadDeps, 'bus'>, t: Said, items: readonly LedgerItem[], reply: string): boolean => {
  const read = readOf(reply, t, new Set(shown(items).map((i) => i.id)));
  if (read === null) return true;
  let stored = [kept(d, t, 'decision', read.decisions), kept(d, t, 'fact', read.facts), kept(d, t, 'commitment', read.commitments)].every(Boolean);
  for (const item of read.done) if (d.bus.emit({ type: 'ledger.marked', item, status: 'done', by: null }) === null) stored = false;
  for (const item of read.dropped) if (d.bus.emit({ type: 'ledger.marked', item, status: 'dropped', by: null }) === null) stored = false;
  return stored;
};

/** Page the active turn's already spoken words from the beginning, retaining the legacy clipping rules. */
const saidAfter = (ctx: ToolContext, start: Extract<Stamped, { type: 'turn.started' }>): Result<Said, string> => {
  let input = start.input, said = '', seq = start.seq + 1;
  for (;;) {
    const rows = ctx.store.recent(['turn.delta', 'turn.steered', 'turn.done', 'turn.error'], LEDGER.read, undefined, { seq, turns: [ctx.turnId], order: 'oldest' });
    if (!rows.ok) return err(`cannot read this ledger turn: ${rows.error.message}`);
    for (const e of rows.value) {
      if (e.type === 'turn.done' || e.type === 'turn.error') return err('this ledger turn has ended');
      if (e.type === 'turn.delta') said = `${said}${e.text}`.slice(0, LEDGER.saidChars);
      if (e.type === 'turn.steered') input = `${input}\n${e.input}`;
      seq = e.seq + 1;
    }
    if (rows.value.length < LEDGER.read) break;
  }
  return ok({ seq: start.seq, turnId: ctx.turnId, input, said });
};

/** Find the active start independently of streamed chunks; the model cannot invent its validation context. **The
 *  newest start of this turn's own id**, never the newest start of any: the daemon's news is a turn of its own, and a
 *  line that files a task has that news land inside its turn — the newest start was then the news's, and the record
 *  was refused with "needs the active chat turn" on every line that filed work (the live room, 2026-11-26). */
const currentSaid = (ctx: ToolContext): Result<Said, string> => {
  const starts = ctx.store.recent(['turn.started'], 1, undefined, { turns: [ctx.turnId] });
  if (!starts.ok) return err(`cannot read this ledger turn: ${starts.error.message}`);
  const start = starts.value[0];
  return start?.type !== 'turn.started' || start.turnId !== ctx.turnId || start.kind !== 'chat'
    ? err('record_ledger needs the active chat turn') : saidAfter(ctx, start);
};

const ledgerInput = (ctx: ToolContext, input: Read): Result<Read, string> => {
  const spent = spending.get(ctx.store);
  if (spent === undefined) return err('the ledger is not available in this chat');
  if (spent.day === midnight(Date.now()) && spent.calls >= LEDGER.callsPerDay) return err('the ledger daily bound is reached');
  const t = currentSaid(ctx);
  if (!t.ok) return t;
  if (plain(t.value.input) === '') return err('the ledger needs an owner line');
  const open = new Set(shown(ledgerOf(ctx.store, folderKey(ctx.cwd, ctx.repo))).map((i) => i.id));
  const read = readOf(JSON.stringify(input), t.value, open);
  if (read === null) return err('ledger items must be an object of decisions, facts, commitments, done and dropped');
  return ok(read);
};

/** **An item that does not hold is left out, not the call refused** (2026-12-03): one unsaid quote refused the whole call
 *  and the chat called again, a round trip on Opus 5.5 (matrix run 7: devjson, binv). The kept items stand; the answer
 *  names how many were left out and why, so the next turn quotes better. */
const LEFT_OUT = 'left out: a decision or fact quotes the user’s line word for word, a commitment quotes your reply, and done and dropped name open items.';

/** Stage validated quotes; readTurn commits them only when the answered turn ends, using its existing budget. */
export const recordLedger = (ctx: ToolContext, input: Read): Result<string, string> => {
  const recorded = recordingFor(ctx, 'record_ledger');
  if (!recorded.ok) return recorded;
  const { turn, after } = recorded.value;
  const read = ledgerInput(ctx, input);
  if (!read.ok) return read;
  const missing = count(input) - count(read.value);
  const left = missing > 0 ? ` ${String(missing)} ${LEFT_OUT}` : '';
  if (count(read.value) === 0) return ok(`No ledger items.${left} ${after}`);
  if (turn.ledger !== undefined) return ok(`Ledger items are already kept for this turn; these were not added. ${after}`);
  turn.ledger = read.value;
  return ok(`Ledger items kept for when this turn ends.${left} ${after}`);
};

/** One chat turn read for the ledger, if the day's budget holds a call; a failed call only logs. */
export const readTurn = async (d: ReadDeps, spent: Spent, items: readonly LedgerItem[], t: Said): Promise<void> => {
  if (plain(t.input) === '' || !spend(spent, d.now())) return;
  const turn = t.turnId === undefined ? null : recordingTurn(d.bus, t.turnId);
  if (turn !== null) {
    if (turn.ledger !== undefined && !keepRead(d, t, items, JSON.stringify(turn.ledger))) turn.failure = 'the ledger could not store this turn’s records';
    return;
  }
  const open = shown(items);
  const reply = await d.door(prompt(t, open), LEDGER.outputTokens, LEDGER.callMs);
  if (!reply.ok) {
    log(`the ledger's read of a chat turn failed: ${reply.error}`);
    return;
  }
  keepRead(d, t, items, reply.value);
};
