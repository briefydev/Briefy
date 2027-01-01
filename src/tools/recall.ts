import { z } from 'zod';
import { ACK, type Stamped } from '../core/events.js';
import { err, mapErr, ok, type Result } from '../core/result.js';
import type { Memory } from '../memory/store.js';
import { defineTool, type ToolContext } from './types.js';

const DEFAULT_LIMIT = 5;

/** **Every word said here, since the first turn**: your lines, the lines you steered a turn with, and Briefy's answers.
 *  Read from the event log the transcript is already kept in (never a second store), and from its first row — not from
 *  a `/clear`, and not from what the chat's own thread still holds after a summary. */
const SAID: readonly string[] = ['turn.started', 'turn.steered', 'turn.delta'];

/** One thing said, word for word: when, in which turn (the seq its `turn.started` was given, as the ledger names a
 *  turn — a turn id restarts with every session; null when the log holds no start for it), its own seq (where the
 *  next read goes on from: rows said in one millisecond share a date, never a seq), and whose words they are: yours, Briefy's, or the
 *  sender's the line came with. */
type Said = { readonly date: string; readonly turn: number | null; readonly seq: number; readonly who: string; readonly words: string };

/** Rows one read takes while news lines and acks are passed over: a busy day is a few reads, not one per row. */
const PAGE = 200;

/** The most characters of one row handed back: a pasted file kept as a line of yours is said as cut, never sent whole
 *  (2026-12-13: one pasted picture came back as 7.5 MB, and no call after it could be sent). */
const ROW_CHARS = 20_000;
const cut = (words: string): string => (words.length <= ROW_CHARS ? words : `${words.slice(0, ROW_CHARS)} … (${String(words.length - ROW_CHARS)} more characters not shown)`);

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** A day (`2026-10-12`, read in this machine's time) or a moment; `end` reads a day as through its last millisecond. */
const momentOf = (text: string, o: { readonly end: boolean }): number | null => {
  if (DAY.test(text)) {
    const [y = 0, m = 1, d = 1] = text.split('-').map(Number);
    return new Date(y, m - 1, o.end ? d + 1 : d).getTime();
  }
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : at + (o.end ? 1 : 0);
};

/** A line whose row does not say who sent it: one kept before rows said so, or one that joined a turn anybody's could. */
const NOT_KNOWN = 'not known';
const senderOf = (e: Extract<Stamped, { type: 'turn.started' }>): string => e.from ?? (e.typed === undefined ? NOT_KNOWN : 'you');
/** Only the person's own lines join a turn of their checked terminal (`harness/front-steer.ts`). */
const steererOf = (start: Stamped | undefined): string => (start?.type === 'turn.started' && start.typed === 'here' ? 'you' : NOT_KNOWN);

/** The row as said, or null for one nobody said in the chat: a daemon's news line, a `→` ack.
 *  `start`: the row its turn started with. */
const saidOf = (e: Stamped, start?: Stamped): Omit<Said, 'turn' | 'seq'> | null => {
  const date = new Date(e.at).toISOString();
  if (e.type === 'turn.started') return e.kind === 'event' ? null : { date, who: senderOf(e), words: e.input };
  if (e.type === 'turn.steered') return { date, who: steererOf(start), words: e.input };
  if (e.type === 'turn.delta' && !e.text.startsWith(ACK)) return { date, who: 'briefy', words: e.text };
  return null;
};

/** `seq`: the first seq read — the one after an `after` given, so a read goes on past rows that share a millisecond. */
type Range = { readonly at: number; readonly until: number; readonly seq: number; readonly words: readonly string[] };
/** The last `limit` rows said, oldest first: a read that names no words, no dates and no place to go on from. */
const lastRows = (ctx: ToolContext, limit: number): Result<readonly Stamped[], string> => {
  // Up to the turn that asks: its own words are no memory, and a long answer's pieces filled the page.
  const asking = ctx.store.recent(['turn.started'], 1, ctx.repo, { turns: [ctx.turnId] });
  if (!asking.ok) return err(asking.error.message);
  const read = ctx.store.recent(SAID, Math.max(limit, PAGE), ctx.repo, { until: asking.value[0]?.at ?? Number.MAX_SAFE_INTEGER });
  return read.ok ? ok(read.value.filter((e) => saidOf(e) !== null).sort((a, b) => a.seq - b.seq).slice(-limit)) : err(read.error.message);
};

/** The first `limit` rows said in the range, oldest first: read a page at a time from its first row, so the first
 *  turn is never the one dropped, and a news line or an ack is passed over rather than taking a hit's place. */
const saidRows = (ctx: ToolContext, limit: number, range: Range): Result<readonly Stamped[], string> => {
  const found: Stamped[] = [];
  let { seq } = range;
  while (found.length < limit) {
    const read = ctx.store.recent(SAID, Math.max(limit, PAGE), ctx.repo, { ...range, seq, order: 'oldest' });
    if (!read.ok) return err(read.error.message);
    found.push(...read.value.filter((e) => saidOf(e) !== null));
    const last = read.value.at(-1);
    if (last === undefined || read.value.length < Math.max(limit, PAGE)) break;
    seq = last.seq + 1;
  }
  return ok(found.slice(0, limit));
};

/** The row each row's turn started with, in one read: a line's own, or for a steer or an answer the newest `turn.started` of its
 *  turn id before it — however many turns started in between (a queued or a steered turn, a late answer). */
const startsOf = (ctx: ToolContext, rows: readonly Stamped[]): Result<(e: Stamped) => Stamped | undefined, string> => {
  const ids = [...new Set(rows.flatMap((e) => (e.type !== 'turn.started' && 'turnId' in e && e.turnId !== undefined ? [e.turnId] : [])))];
  if (ids.length === 0) return ok((e) => e);
  const read = ctx.store.recent(['turn.started'], Number.MAX_SAFE_INTEGER, ctx.repo, { turns: ids });
  if (!read.ok) return err(read.error.message);
  const starts = read.value;
  return ok((e) => {
    if (e.type === 'turn.started' || !('turnId' in e)) return e;
    return starts.findLast((s) => 'turnId' in s && s.turnId === e.turnId && s.seq < e.seq);
  });
};

/** On a turn the chat takes by itself for the person, the store reads only the work the turn is about: no conversation. */
const NOT_TYPED = 'recall: nobody typed this turn, so it reads only the work it is about and no conversation. The conversation can be searched on the user\'s next line.';

type Asked = { readonly query: string; readonly limit: number; readonly from?: string | undefined; readonly to?: string | undefined; readonly after?: number | undefined };

/** What is asked for: the words, the dates read as milliseconds, and the seq read on from. */
const rangeOf = (input: Asked): Result<Range, string> => {
  const words = input.query.split(/\s+/u).filter((w) => w !== '');
  const at = input.from === undefined ? 0 : momentOf(input.from, { end: false });
  const until = input.to === undefined ? Number.MAX_SAFE_INTEGER : momentOf(input.to, { end: true });
  if (at === null || until === null) return err(`recall: not a date: ${String(at === null ? input.from : input.to)}`);
  return ok({ at, until, seq: input.after === undefined ? 0 : input.after + 1, words });
};

/** The conversation searched: every word given in each row returned, inside the dates given, this repo's only (A8). */
const conversation = (input: Asked, ctx: ToolContext): Result<readonly Said[], string> => {
  const range = rangeOf(input);
  if (!range.ok) return range;
  const named = range.value.words.length > 0 || input.from !== undefined || input.to !== undefined || input.after !== undefined;
  const rows = named ? saidRows(ctx, input.limit, range.value) : lastRows(ctx, input.limit);
  if (!rows.ok) return rows;
  const starts = startsOf(ctx, rows.value);
  if (!starts.ok) return starts;
  return ok(rows.value.flatMap((e) => {
    const start = starts.value(e), said = saidOf(e, start);
    return said === null ? [] : [{ ...said, words: cut(said.words), turn: start?.seq ?? null, seq: e.seq }];
  }));
};

export const recall = defineTool({
  name: 'recall',
  description:
    'Search stored memories by words, best matches first. With in: "conversation", search everything said in this repo\'s chat since its first turn instead — by words (each must appear), by dates (from/to: a day YYYY-MM-DD or a moment), or both, or neither for the last things said — and get the exact words with their date, turn, seq and who said them (only `you` is the user), oldest first, the first `limit`; for more, ask the same way with after: the last seq. Quote them as they are.',
  schema: z.object({
    query: z.string().default(''),
    limit: z.number().int().positive().default(DEFAULT_LIMIT),
    in: z.enum(['memory', 'conversation']).default('memory'),
    from: z.string().optional(),
    to: z.string().optional(),
    after: z.number().int().nonnegative().optional(),
  }),
  permission: 'read',
  cost: 'io',
  // Scoped to the repo the front serves: another repo's decisions are not an answer about this one (A8).
  handler: (input, ctx): Promise<Result<readonly Memory[] | readonly Said[], string>> => {
    if (input.in === 'conversation') return Promise.resolve(ctx.store.workOnly === true ? err(NOT_TYPED) : conversation(input, ctx));
    if (input.query.trim() === '') return Promise.resolve(err('recall: memory is searched by words'));
    return Promise.resolve(mapErr(ctx.store.recall(input.query, input.limit, ctx.repo), (e) => e.message));
  },
});
