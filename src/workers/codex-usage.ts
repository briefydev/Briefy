// Both exec CLIs, 0.160.0 and 0.166.0, repeat the session's cumulative usage on resume (2026-11-18).
// Read the exact session's saved counter before each turn, including a replacement worker's first turn.
// Compare the stream with the saved total: a CLI reporting a turn's share instead also remains correct.
import { join } from 'node:path';
import { z } from 'zod';
import type { ThreadEvent } from '@openai/codex-sdk';
import { tryCatch } from '../core/result.js';
import { recordOf } from '../core/schema.js';
import { costUsd } from '../providers/models.js';
import { EMPTY_USAGE, type Usage } from '../providers/types.js';
import type { WorkerEvent } from './adapter.js';
import { openWritten, writtenUnder } from './jail-written.js';
import { scanBack } from './session-log.js';
import type { Relayed } from './codex-events.js';
import { countSchema, limitsIn } from './codex-meter.js';
import { withCause, withFault, type Cause, type Known } from '../core/fault.js';
import { codexCause, codexCut, codexUnclassed, OFFLINE } from '../providers/cause.js';
import { spentOn } from '../providers/keys.js';
import { codexRetry } from '../providers/retry.js';

const count = z.number().nonnegative();
const counters = z.object({ input_tokens: count, output_tokens: count, cached_input_tokens: count, cache_write_input_tokens: count });
const record = z.object({ type: z.string().optional(), payload: z.object({ type: z.string(), role: z.string().optional(), turn_id: z.string().optional(), info: z.object({ total_token_usage: z.unknown(), last_token_usage: z.unknown().optional() }).nullish() }) });
/** The model each turn was set to run on, there even when the spawn left the choice to the CLI. The log names none that
 *  served it. */
const context = z.object({ type: z.literal('turn_context'), payload: z.object({ turn_id: z.string(), model: z.string().min(1) }) });
const UNKNOWN = 'Codex usage is unknown for this turn; its spend must not be treated as zero.';
/** `ended`: the newest turn finished; one still at work, or cut off with its process, may have spent more than it saved. */
type Reading = { readonly total: Usage; readonly initial: Usage | null; readonly turn: string; readonly current: boolean; readonly asked: string | null; readonly ended: boolean };
const fields = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
const usageOf = (value: unknown): Usage | null => {
  const parsed = counters.safeParse(value);
  if (!parsed.success) return null;
  const u = parsed.data;
  return { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cached_input_tokens, cacheWrite: u.cache_write_input_tokens };
};
const delta = (after: Usage, before: Usage): Usage | null => {
  if (fields.some((key) => after[key] < before[key])) return null;
  return { input: after.input - before.input, output: after.output - before.output, cacheRead: after.cacheRead - before.cacheRead, cacheWrite: after.cacheWrite - before.cacheWrite };
};
const initialOf = (info: { readonly total_token_usage?: unknown; readonly last_token_usage?: unknown }): Usage | null => {
  const total = usageOf(info.total_token_usage), last = usageOf(info.last_token_usage);
  return total === null || last === null ? null : delta(total, last);
};
const responseItem = (line: z.infer<typeof record>): boolean => line.type === 'response_item' && (line.payload.role === 'assistant' || ['function_call', 'custom_tool_call'].includes(line.payload.type));

/** No newest-file guess: another session in the same home must never become this one's baseline. The folder is
 *  walked off the daemon's loop (`daemon-loop.test.ts`): a home keeps every session it ever ran. */
export const rollout = async (home: string | null, session: string | null): Promise<string | null> => {
  if (home === null || session === null) return null;
  return (await writtenUnder(join(home, 'sessions'))).find((file) => file.endsWith(`-${session}.jsonl`)) ?? null;
};

type Scan = { total: Usage | null; initial: Usage | null; turn: string; seen: boolean; skipped: boolean; response: boolean; ended: boolean; asked: { readonly turn: string; readonly model: string } | null };
/** A saved counter, read back from the newest: the first one seen is the session's total. The scan stops at the newest
 *  turn that saved one, so a turn's end seen before any skipped start is the newest turn's. */
const counted = (state: Scan, p: z.infer<typeof record>['payload']): void => {
  if (p.type === 'task_complete' && !state.skipped) state.ended = true;
  const info = p.type === 'token_count' ? p.info : null;
  if (info === undefined || info === null) return;
  if (!state.seen) state.total = usageOf(info.total_token_usage);
  state.seen = true; state.initial = initialOf(info); state.response = false;
};

const reading = async (home: string | null, session: string | null): Promise<Reading | null> => {
  const file = await rollout(home, session);
  if (file === null) return null;
  const state: Scan = { total: null, initial: null, turn: '', seen: false, skipped: false, response: false, ended: false, asked: null };
  await scanBack(file, (line) => {
    const value = recordOf(line), asked = context.safeParse(value);
    if (asked.success) { state.asked = { turn: asked.data.payload.turn_id, model: asked.data.payload.model }; return undefined; }
    const parsed = record.safeParse(value);
    if (!parsed.success) return undefined;
    const p = parsed.data.payload;
    counted(state, p);
    if (responseItem(parsed.data)) state.response = true;
    if (p.type !== 'task_started') return undefined;
    if (!state.seen) { state.skipped = true; return undefined; }
    state.turn = p.turn_id ?? '';
    return true;
  });
  const asked = state.asked?.turn === state.turn ? state.asked.model : null;
  return state.total === null || state.turn === '' ? null : { total: state.total, initial: state.response ? state.initial : null, turn: state.turn, current: !state.skipped, asked, ended: state.ended };
};

const same = (a: Usage, b: Usage): boolean => fields.every((key) => a[key] === b[key]);
const newlyUsed = (before: Reading | null, after: Reading): Usage | null => {
  const initial = before?.total ?? after.initial;
  return initial === null ? null : delta(after.total, initial);
};

/** **A turn's use, priced where a key paid for it**: `paid`, what paid as it began and as it ended, since a plan can come or
 *  go between them. A plan's turn bills nothing. A model nobody prices books 0, and the day counts its tokens. */
export const pricedOnKey = (e: WorkerEvent, paid: readonly ('plan' | 'api' | undefined)[]): WorkerEvent =>
  e.type !== 'usage' || !paid.includes('api') ? e : { ...e, costUsd: costUsd(e.model ?? e.asked ?? '', e.usage) ?? 0 };

const ranOn = (r: Reading): { readonly model: null; readonly asked?: string } => ({ model: null, ...(r.asked === null ? {} : { asked: r.asked }) });
const unknownUsage = (): Relayed => ({ type: 'relayed', events: [{ type: 'error', message: UNKNOWN }] });
const completedUsage = (o: { readonly before: Reading | null; readonly after: Reading | null; readonly reported: unknown; readonly session: string | null }): Relayed => {
  const { before, after } = o, reported = usageOf(o.reported);
  if (after === null || !after.current || before?.turn === after.turn || reported === null) return unknownUsage();
  // An interrupted first response may save no counter. The next turn's first response supplies its own baseline:
  // total minus last-request usage. That recovers this turn without inventing a cost for the interrupted one.
  const used = newlyUsed(before, after);
  if (used === null || !(same(reported, after.total) || same(reported, used))) return unknownUsage();
  return { type: 'relayed', events: [{ type: 'usage', usage: used, sourceKey: JSON.stringify(['codex-exec-turn', o.session, after.turn]), contextTokens: null, costUsd: 0, window: null, ...ranOn(after) }] };
};

/** **Codex's own sub-agents, metered from their own logs.** `codex exec --json` leaves a sub-agent's usage out of its
 *  parent's turn totals (CLI 0.166.0 on a stand-in: 5 requests, totals said 3). Each sub-agent keeps its own log in the
 *  same home, whose first record names the thread that started it (`source.subagent.thread_spawn`, CLI 0.167.0). */
const spawned = z.object({ type: z.literal('session_meta'), payload: z.object({ id: z.string(), source: z.object({ subagent: z.object({ thread_spawn: z.object({ parent_thread_id: z.string() }) }) }) }) });
export const firstLine = async (file: string): Promise<string> => {
  const opened = await tryCatch(() => openWritten(file));
  if (!opened.ok) return '';
  try {
    for await (const line of opened.value.readLines({ autoClose: false })) return line;
    return '';
  } finally { await opened.value.close(); }
};
/** The sub-agents a session started, and theirs in turn, by the parent each log names. */
const subagentsOf = async (home: string | null, session: string | null): Promise<readonly string[]> => {
  if (home === null || session === null) return [];
  const files = await writtenUnder(join(home, 'sessions'));
  const parents = new Map<string, string>();
  for (const file of files.filter((name) => name.endsWith('.jsonl'))) {
    const meta = spawned.safeParse(recordOf(await firstLine(file)));
    if (meta.success) parents.set(meta.data.payload.id, meta.data.payload.source.subagent.thread_spawn.parent_thread_id);
  }
  const mine = new Set([session]);
  const more = (): string[] => [...parents].filter(([child, parent]) => mine.has(parent) && !mine.has(child)).map(([child]) => child);
  for (let found = more(); found.length > 0; found = more()) for (const child of found) mine.add(child);
  mine.delete(session);
  return [...mine];
};
type Spent = ReadonlyMap<string, Usage>;
/** What each sub-agent had saved before the turn: the turn books only what it added. */
const spentBefore = async (home: string | null, session: string | null): Promise<Spent> =>
  new Map(await Promise.all((await subagentsOf(home, session)).map(async (id) => [id, (await reading(home, id))?.total ?? EMPTY_USAGE] as const)));
const nothing = (u: Usage): boolean => fields.every((key) => u[key] === 0);
/** Each sub-agent's share of this turn, booked under the parent's turn so a replay books it once. One that saved no
 *  counter, or was still at work as the turn ended, is said unknown beside what it saved — never a zero. */
const shareOf = (id: string, now: Reading | null, o: { readonly turn: string; readonly before: Spent }): readonly Relayed[] => {
  const used = now === null ? null : delta(now.total, o.before.get(id) ?? EMPTY_USAGE);
  if (now === null || used === null) return [unknownUsage()];
  const moved = !nothing(used);
  const booked: Relayed[] = moved ? [{ type: 'relayed', events: [{ type: 'usage', usage: used, sourceKey: JSON.stringify(['codex-exec-subagent', id, o.turn]), contextTokens: null, costUsd: 0, window: null, ...ranOn(now) }] }] : [];
  const open = !(now.ended && now.current) && (moved || !o.before.has(id));
  return open ? [...booked, unknownUsage()] : booked;
};
/** Nothing where the parent's own turn could not be read: that turn is already said unknown. */
async function* subagentUsage(o: { readonly home: string | null; readonly session: string | null; readonly after: Reading | null; readonly before: Spent }): AsyncGenerator<Relayed> {
  const turn = o.after?.turn;
  if (turn === undefined) return;
  for (const id of await subagentsOf(o.home, o.session)) yield* shareOf(id, await reading(o.home, id), { turn, before: o.before });
}

/** **For a turn on an app-server**, which says what its own thread uses: what that thread's log had counted before it, null
 *  where that cannot be read, and what its sub-agents add. */
export const savedBefore = async (o: { readonly home: string | null; readonly session: string | null }): Promise<{ readonly before: Usage | null; readonly subagents: (session: string) => AsyncGenerator<Relayed> }> => {
  const spent = await spentBefore(o.home, o.session), saved = o.session === null ? EMPTY_USAGE : (await reading(o.home, o.session))?.total;
  return {
    before: saved ?? null,
    subagents: async function* subagents(session) { yield* subagentUsage({ home: o.home, session, after: await reading(o.home, session), before: spent }); },
  };
};

/** Missing/reset counters are a limitation, never a zero row. Receipts survive a replay or a new worker.
 *  Awaited before the turn starts: the saved counter read here is the one the turn has not yet added to. */
type Turn = { completed: boolean; failed: boolean; /** Held until the CLI has exited: only then is the end of the turn surely in its log. */ end?: Extract<ThreadEvent, { type: 'turn.failed' }>; /** What the try before met. */ trying?: Cause | undefined };
/** A line that says the turn failed, kept in `turn`; a try again is none, and the stream names no class for one: whatever
 *  ended it, no whole answer came. */
const failing = (turn: Turn, event: ThreadEvent): boolean => {
  if (event.type.startsWith('item.')) turn.trying = undefined;
  if (event.type === 'turn.failed') turn.end = event;
  if (event.type !== 'error') return event.type === 'turn.failed';
  const retry = codexRetry(event.message) !== null;
  if (retry) turn.trying = OFFLINE;
  return !retry;
};
const failedUsage = (turn: Turn, why?: { readonly message: string } & Known): readonly Relayed[] => {
  if (turn.failed) return [];
  turn.failed = true;
  const unknown = turn.completed ? [] : [unknownUsage()];
  return why === undefined ? unknown : [...unknown, { type: 'relayed', events: [{ type: 'error', message: why.message, ...withFault(why.fault), ...withCause(why.cause) }] }];
};
/** The end of a turn that failed, as the session log keeps it: the stream has its words alone, the log Codex's own class. */
const ended = z.object({ type: z.literal('event_msg'), payload: z.object({ type: z.literal('task_complete'), error: z.object({ codex_error_info: z.unknown() }).nullish() }) });
const begun = z.object({ type: z.literal('event_msg'), payload: z.object({ type: z.literal('task_started'), turn_id: z.string().optional() }) });
const FULL = 100;
type Failure = { readonly info?: unknown; readonly resetsAt: number | null };
type Ending = { readonly home: string | null; readonly session: string | null; /** The turn the log ended on before this one, '' where it held none. */ readonly before: string };
/** The turn a log ends on, by its id; '' where it holds none. */
const lastTurn = async (home: string | null, session: string | null): Promise<string> => {
  const file = await rollout(home, session);
  let turn = '';
  if (file !== null) await scanBack(file, (line) => {
    const start = begun.safeParse(recordOf(line));
    turn = start.success ? start.data.payload.turn_id ?? '' : '';
    return start.success ? true : undefined;
  });
  return turn;
};
type Found = { info?: unknown; resetsAt: number | null; /** The turn it was read to the start of; null while none was met. */ turn: string | null };
/** One line of a turn's end, read last first: true at the turn's start. */
const heardIn = (found: Found, value: unknown): true | undefined => {
  const end = ended.safeParse(value), count = countSchema.safeParse(value), start = begun.safeParse(value);
  if (end.success) found.info = end.data.payload.error?.codex_error_info;
  // The window that is full names the reset, and the longest of two is the one that holds.
  if (count.success) found.resetsAt ??= (limitsIn(count.data.payload.rate_limits) ?? []).findLast((w) => w.used >= FULL)?.resets ?? null;
  if (!start.success) return undefined;
  found.turn = start.data.payload.turn_id ?? '';
  return true;
};
/** Read back to the turn's own start: a turn that failed before it wrote one says nothing here, whatever the last said. */
const failure = async ({ home, session, before }: Ending): Promise<Failure> => {
  const file = await rollout(home, session), found: Found = { resetsAt: null, turn: null };
  if (file !== null) await scanBack(file, (line) => heardIn(found, recordOf(line)));
  return found.turn === null || (before !== '' && found.turn === before) ? { resetsAt: null } : found;
};
const causeOf = ({ info, resetsAt }: Failure, trying: Cause | undefined): Known => {
  const cause = codexCause(info), spent = codexCut(info) ? spentOn('codex') : null;
  if (spent !== null) return spent;
  if (cause !== undefined) return withCause(cause.kind === 'limit' ? { ...cause, resetsAt } : cause);
  return codexUnclassed(info) ? withCause(trying) : {};
};
type Why = { readonly known: Known; /** What Briefy adds under Codex's own words, or ''. */ readonly beside: string };
/** What a turn that did not finish leaves to say: its failure, or that its usage is unknown. */
const ending = async (turn: Turn, why: () => Promise<Why>): Promise<readonly (ThreadEvent | Relayed)[]> => {
  if (turn.end !== undefined) { const { known, beside } = await why(); return [{ ...turn.end, error: { message: `${turn.end.error.message}${beside}` }, ...known }]; }
  return turn.completed || turn.failed ? [] : [unknownUsage()];
};
const said = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown));
/** `elsewhere`: what to say where the session ran on another provider than Briefy's (`codex-elsewhere.ts`), of a turn that a
 *  refused sign-in ended or nothing named. That sign-in is not Briefy's, so its login is not said to have lapsed. */
export const codexTurnUsage = async (o: { readonly home: string | null; readonly session: string | null; readonly elsewhere?: (session: string | null) => Promise<string | null> }): Promise<(events: AsyncIterable<ThreadEvent>) => AsyncGenerator<ThreadEvent | Relayed>> => {
  const before = o.session === null ? { total: EMPTY_USAGE, initial: EMPTY_USAGE, turn: '', current: true, asked: null, ended: true } : await reading(o.home, o.session);
  const spent = await spentBefore(o.home, o.session), last = await lastTurn(o.home, o.session);
  const why = async (turn: Turn, session: string | null): Promise<Why> => {
    const failed = await failure({ home: o.home, session, before: last }), known = causeOf(failed, turn.trying);
    const signIn = known.cause === undefined ? codexUnclassed(failed.info) : known.cause.kind === 'login';
    const note = signIn ? await o.elsewhere?.(session) ?? null : null;
    return note === null ? { known, beside: '' } : { known: withFault(known.fault), beside: `\n${note}` };
  };
  return async function* (events) {
    let session = o.session;
    const turn: Turn = { completed: false, failed: false };
    try {
      for await (const event of events) {
        if (event.type === 'thread.started') session = event.thread_id;
        if (failing(turn, event)) yield* failedUsage(turn);
        if (event.type !== 'turn.completed') { yield* turn.end === event ? [] : [event]; continue; }
        turn.completed = true;
        const after = await reading(o.home, session);
        yield completedUsage({ before, after, reported: event.usage, session });
        yield* subagentUsage({ home: o.home, session, after, before: spent });
      }
    } catch (cause) {
      // A non-zero SDK exit after turn.failed wraps the reason the vendor already gave.
      const { known, beside } = await why(turn, session);
      yield* failedUsage(turn, { message: `${said(cause)}${beside}`, ...known });
    }
    yield* await ending(turn, () => why(turn, session));
  };
};
