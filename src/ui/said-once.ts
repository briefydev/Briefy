// **One answer, said once** (walk 1 item 31, seen again in walks 4 and 5). The chat wrote its answer, made its
// bookkeeping call — `record_ledger` or `suggest_next`, which the chat draws no row for (`state.ts reduceTool`) — and
// then wrote the answer again, and both were drawn, run together as one reply: "All 5 tests pass, and none fail." twice,
// and the refusal that named rule 19, whole, twice. Those calls are gone since 2026-12-13; a store's older turns still
// carry them (`core/events.ts tool.called record`), and a CLI's own loop still writes again after a call's result. So
// what the turn writes after such a call is held off the screen until its stretch ends — a line of the turn's own (a
// call, a line steered in), or the turn's end — and then a repeat takes the place of what it repeats, in one step, never
// stacks under it; words that say something new are drawn after the answer, as they always were.
//
// **Held where the turn already said something, and only there**: in the reply standing last when the call is made, or —
// where a call's rows stand under that reply ("All 5 tests pass." `Ran npm test`, then the ledger) — in the next reply the
// turn opens. A turn whose first words come after the call has nothing to repeat, and its answer streams as ever.
//
// **A stretch cut short is never whole** (walk 5 review): a repeat stopped, or failed, part way never takes the answer's
// place — it would lose the answer's last words (`/forget 19`) — and news that lands in the middle (a task merged) is no
// line of the turn's: the hold goes on across it, so the rest of the repeat never starts a second copy under that row.
import { servedSaid } from '../core/model-said.js';
import type { Stamped } from '../core/events.js';
import type { Keyed, Line, Screen } from './state.js';

type Reply = Extract<Keyed, { kind: 'reply' }>;
/** `whole`: the stretch was written to its end — the turn went on to a line of its own, or ended by itself. */
type Ended = { readonly whole: boolean };

/** The share of a text's words another must carry to say it again. High, so a real second part that reuses a few of
 *  the first one's words — "The tests pass on main." and then "The tests pass on the branch too." — stands. */
const REPEATS = 0.9;

const LETTER = /[\p{L}\p{N}]/u;
/** The marks a word may open on and still name a thing by: `/forget`, `#19`, `@src`, `~/notes`, `.env`, `-v`. */
const NAMES: ReadonlySet<string> = new Set(['/', '#', '@', '~', '.', '-']);

/** A word without the marks around it that a repeat does not read — quotes, backticks, a full stop: "`/forget 19`."
 *  reads `/forget` and `19`, and `package.json` stays whole. */
const bare = (word: string): string => {
  let from = -1, to = -1, at = 0;
  for (const ch of word) {
    if (from < 0 && (LETTER.test(ch) || NAMES.has(ch))) from = at;
    if (LETTER.test(ch)) to = at + ch.length;
    at += ch.length;
  }
  return from < 0 || to <= from ? '' : word.slice(from, to);
};

const wordsOf = (text: string): ReadonlySet<string> => new Set(text.toLowerCase().split(/\s+/u).map(bare).filter((w) => w !== ''));

/** Whether `later` carries all but a tenth of `earlier`'s words: `earlier` said again, so drawing `later` alone loses
 *  nothing of it. */
const carries = (later: string, earlier: string): boolean => {
  const want = wordsOf(earlier);
  if (want.size === 0) return true;
  const have = wordsOf(later);
  return [...want].filter((w) => have.has(w)).length / want.size >= REPEATS;
};

/** What stands of words held after `earlier`: the later in their place where they say them again — only from a stretch
 *  written whole, since a cut-short one may stop short of the earlier's last words — the earlier alone where either
 *  carries the other, and both where the later say something new. */
const joined = (earlier: string, later: string, o: Ended): 'later' | 'earlier' | 'both' => {
  if (later.trim() === '') return 'earlier';
  if (earlier.trim() === '') return 'later';
  if (carries(later, earlier)) return o.whole ? 'later' : 'earlier';
  return carries(earlier, later) ? 'earlier' : 'both';
};

/** A reply with what it held put in: "I haven't filed it…" and then "I haven't filed the version bump…" reads the second. */
const settle = (l: Reply, o: Ended): Reply => {
  if (l.after === undefined) return l;
  const { after, ...reply } = l;
  const how = joined(reply.text, after, o);
  return how === 'earlier' ? reply : { ...reply, text: how === 'later' ? after.trimStart() : reply.text + after };
};

/** Settled from a stretch the turn wrote to its end. */
const WHOLE: Ended = { whole: true };

const openOf = (turnId: string) => (l: Keyed): l is Reply => l.kind === 'reply' && l.turnId === turnId && !l.done;
const heldOf = (turnId: string) => (l: Keyed): l is Reply => openOf(turnId)(l) && l.after !== undefined;

/** The held reply `seq` settled. One the turn opened held, under a call's rows, is weighed against the turn's earlier
 *  replies in the same step: a repeat takes the place of each it says again, one already said goes, and new words stand
 *  under them — so the screen swaps once, and never draws two copies on the way. */
const settledAt = (lines: readonly Keyed[], seq: number, o: Ended): readonly Keyed[] => {
  const held = lines.find((l): l is Reply => l.kind === 'reply' && l.seq === seq);
  if (held === undefined) return lines;
  const own = settle(held, o);
  if (held.text.trim() !== '') return lines.map((l) => (l.seq === seq ? own : l));
  const earlier = lines.filter((l): l is Reply => openOf(held.turnId)(l) && l.seq < seq);
  const ways = earlier.map((e) => joined(e.text, own.text, o));
  const gone = new Set(earlier.filter((_, n) => ways[n] === 'later').map((e) => e.seq));
  const stands = gone.size > 0 || ways.every((w) => w === 'both');
  return lines.flatMap((l) => (gone.has(l.seq) || (l.seq === seq && !stands) ? [] : [l.seq === seq ? own : l]));
};

/** A bookkeeping call of the turn: from here what it writes is held — in its reply standing last that has said something,
 *  or in the next it opens (`opened`). Kept on the screen for the rest of the turn (`recorded`). */
export const heldFrom = (s: Screen, e: { readonly type: string; readonly turnId: string; readonly record?: true | undefined }): Screen => {
  if (e.type !== 'tool.called' || e.record !== true) return s;
  const last = s.lines.at(-1);
  const holds = last !== undefined && openOf(e.turnId)(last) && last.text.trim() !== '';
  return { ...s, recorded: e.turnId, lines: holds ? [...s.lines.slice(0, -1), { ...settle(last, WHOLE), after: '' }] : s.lines };
};

/** A new reply of the turn: held from its first piece after the turn's bookkeeping call where the turn has already said
 *  something it could repeat; said otherwise. */
export const opened = (s: Screen, turnId: string, text: string): { readonly text: string; readonly after?: string } =>
  s.recorded === turnId && s.lines.some((l) => openOf(turnId)(l) && l.text.trim() !== '') ? { text: '', after: text } : { text };

/** News: a task's rows, a note, another turn's words. It lands while an answer is still being written, and is no part of it. */
const NEWS: ReadonlySet<Line['kind']> = new Set(['pair', 'compiled', 'note', 'memo', 'step']);
const newsTo = (turnId: string) => (l: Keyed): boolean => NEWS.has(l.kind) || (l.kind === 'reply' && l.turnId !== turnId);
/** A piece of the turn's text into its reply: the one that holds for it, or else its open reply with nothing but news under
 *  it (2026-12-15: a task's card cut a sentence in two); null where neither is, and the piece opens a reply of its own. */
export const intoReply = (lines: readonly Keyed[], turnId: string, text: string): readonly Keyed[] | null => {
  const held = lines.findLastIndex(heldOf(turnId));
  const at = held >= 0 ? held : lines.findLastIndex((l) => !newsTo(turnId)(l));
  const l = lines[at];
  if (l === undefined || !openOf(turnId)(l)) return null;
  return lines.map((x, i) => (i !== at ? x : l.after === undefined ? { ...l, text: l.text + text } : { ...l, after: l.after + text }));
};

/** The turn a new line is part of — its call, that call's answer, its end — or null: news, a note, another turn's
 *  reply or line, which a hold goes on across. A line steered into the answer is its turn's too (`settledOf`). */
const turnOfLine = (lines: readonly Keyed[], line: Line): string | null => {
  if (line.kind === 'call' || line.kind === 'ended') return line.turnId;
  return line.kind === 'result' ? lines.findLast((l): l is Extract<Keyed, { kind: 'call' }> => l.kind === 'call' && l.callId === line.callId)?.turnId ?? null : null;
};

/** A line of the turn's own under its held reply ends the stretch it held its words for: written whole. */
export const settledOf = (lines: readonly Keyed[], turnId: string | null): readonly Keyed[] => {
  const held = turnId === null ? undefined : lines.findLast(heldOf(turnId));
  return held === undefined ? lines : settledAt(lines, held.seq, WHOLE);
};
/** A new line ends the stretch of the turn it is part of (`turnOfLine`). */
export const settledBy = (lines: readonly Keyed[], line: Line): readonly Keyed[] => settledOf(lines, turnOfLine(lines, line));

/** The turn's end: its held words settled — `whole` only on its own `turn.done`, never a stop or a failure — and its
 *  replies done; and one it wrote before a call that a later reply of the same turn says again whole goes, so the answer
 *  is drawn once, under the call (the turn's own replies only: ids start again at every daemon's boot, and an older turn
 *  of the same id is long done). */
export const saidOnce = (s: Screen, turnId: string, o: Ended): Screen => {
  const open = openOf(turnId);
  const settled = s.lines.filter(heldOf(turnId)).reduce((lines, l) => settledAt(lines, l.seq, o), s.lines);
  const replies = settled.filter(open);
  const again = new Set(o.whole ? replies.filter((r, i) => replies.slice(i + 1).some((later) => carries(later.text, r.text))).map((r) => r.seq) : []);
  return { ...s, ...unrecorded(s, turnId), lines: settled.flatMap((l) => (again.has(l.seq) ? [] : [open(l) ? { ...l, done: true } : l])) };
};

/** The bookkeeping mark let go with its turn — at the turn's end, or a new turn under an id begun again since a boot. */
const unrecorded = (s: Screen, turnId: string): Partial<Screen> => (s.recorded === turnId ? { recorded: null } : {});

/** The model a turn ran on, as its end says it: under the reply, in the bar and in the reader. */
export const answeredBy = (e: Extract<Stamped, { type: 'turn.done' }>): string => servedSaid(e.model, e.asked);
