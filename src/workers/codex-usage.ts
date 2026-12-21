// Both exec CLIs, 0.160.0 and 0.166.0, repeat the session's cumulative usage on resume (2026-11-18).
// Read the exact session's saved counter before each turn, including a replacement worker's first turn.
// Compare the stream with the saved total: a CLI reporting a turn's share instead also remains correct.
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { z } from 'zod';
import type { ThreadEvent } from '@openai/codex-sdk';
import { recordOf } from '../core/schema.js';
import { EMPTY_USAGE, type Usage } from '../providers/types.js';
import { scanBack } from './session-log.js';
import type { Relayed } from './codex.js';

const count = z.number().nonnegative();
const counters = z.object({ input_tokens: count, output_tokens: count, cached_input_tokens: count, cache_write_input_tokens: count });
const record = z.object({ type: z.string().optional(), payload: z.object({ type: z.string(), role: z.string().optional(), turn_id: z.string().optional(), info: z.object({ total_token_usage: z.unknown(), last_token_usage: z.unknown().optional() }).nullish() }) });
/** The model the CLI served each turn on, recorded even when the spawn left the choice to the CLI. */
const context = z.object({ type: z.literal('turn_context'), payload: z.object({ turn_id: z.string(), model: z.string().min(1) }) });
const UNKNOWN = 'Codex usage is unknown for this turn; its spend must not be treated as zero.';
/** `ended`: the newest turn finished; one still at work, or cut off with its process, may have spent more than it saved. */
type Reading = { readonly total: Usage; readonly initial: Usage | null; readonly turn: string; readonly current: boolean; readonly model: string | null; readonly ended: boolean };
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
const rollout = async (home: string | null, session: string | null): Promise<string | null> => {
  if (home === null || session === null) return null;
  const entries = await readdir(join(home, 'sessions'), { recursive: true, withFileTypes: true }).catch(() => []);
  const found = entries.find((entry) => entry.isFile() && entry.name.endsWith(`-${session}.jsonl`));
  const file = found === undefined ? null : join(found.parentPath, found.name);
  return file !== null && (await lstat(file)).isFile() ? file : null;
};

type Scan = { total: Usage | null; initial: Usage | null; turn: string; seen: boolean; skipped: boolean; response: boolean; ended: boolean; served: { readonly turn: string; readonly model: string } | null };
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
  const state: Scan = { total: null, initial: null, turn: '', seen: false, skipped: false, response: false, ended: false, served: null };
  await scanBack(file, (line) => {
    const value = recordOf(line), served = context.safeParse(value);
    if (served.success) { state.served = { turn: served.data.payload.turn_id, model: served.data.payload.model }; return undefined; }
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
  const model = state.served?.turn === state.turn ? state.served.model : null;
  return state.total === null || state.turn === '' ? null : { total: state.total, initial: state.response ? state.initial : null, turn: state.turn, current: !state.skipped, model, ended: state.ended };
};

const same = (a: Usage, b: Usage): boolean => fields.every((key) => a[key] === b[key]);
const newlyUsed = (before: Reading | null, after: Reading): Usage | null => {
  const initial = before?.total ?? after.initial;
  return initial === null ? null : delta(after.total, initial);
};

const unknownUsage = (): Relayed => ({ type: 'relayed', events: [{ type: 'error', message: UNKNOWN }] });
const completedUsage = (o: { readonly before: Reading | null; readonly after: Reading | null; readonly reported: unknown; readonly session: string | null; readonly model: string | null }): Relayed => {
  const { before, after } = o, reported = usageOf(o.reported);
  if (after === null || !after.current || before?.turn === after.turn || reported === null) return unknownUsage();
  // An interrupted first response may save no counter. The next turn's first response supplies its own baseline:
  // total minus last-request usage. That recovers this turn without inventing a cost for the interrupted one.
  const used = newlyUsed(before, after);
  if (used === null || !(same(reported, after.total) || same(reported, used))) return unknownUsage();
  return { type: 'relayed', events: [{ type: 'usage', usage: used, sourceKey: JSON.stringify(['codex-exec-turn', o.session, after.turn]), contextTokens: null, costUsd: 0, window: null, model: after.model ?? o.model }] };
};

/** **Codex's own sub-agents, metered from their own logs.** `codex exec --json` leaves a sub-agent's usage out of its
 *  parent's turn totals (CLI 0.166.0 on a stand-in: 5 requests, totals said 3). Each sub-agent keeps its own log in the
 *  same home, whose first record names the thread that started it (`source.subagent.thread_spawn`, CLI 0.167.0). */
const spawned = z.object({ type: z.literal('session_meta'), payload: z.object({ id: z.string(), source: z.object({ subagent: z.object({ thread_spawn: z.object({ parent_thread_id: z.string() }) }) }) }) });
const firstLine = async (file: string): Promise<string> => {
  const input = createReadStream(file, 'utf8');
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) return line;
    return '';
  } finally { input.destroy(); }
};
/** The sub-agents a session started, and theirs in turn, by the parent each log names. */
const subagentsOf = async (home: string | null, session: string | null): Promise<readonly string[]> => {
  if (home === null || session === null) return [];
  const entries = await readdir(join(home, 'sessions'), { recursive: true, withFileTypes: true }).catch(() => []);
  const parents = new Map<string, string>();
  for (const entry of entries.filter((e) => e.isFile() && e.name.endsWith('.jsonl'))) {
    const meta = spawned.safeParse(recordOf(await firstLine(join(entry.parentPath, entry.name))));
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
  const booked: Relayed[] = moved ? [{ type: 'relayed', events: [{ type: 'usage', usage: used, sourceKey: JSON.stringify(['codex-exec-subagent', id, o.turn]), contextTokens: null, costUsd: 0, window: null, model: now.model }] }] : [];
  const open = !(now.ended && now.current) && (moved || !o.before.has(id));
  return open ? [...booked, unknownUsage()] : booked;
};
/** Nothing where the parent's own turn could not be read: that turn is already said unknown. */
async function* subagentUsage(o: { readonly home: string | null; readonly session: string | null; readonly after: Reading | null; readonly before: Spent }): AsyncGenerator<Relayed> {
  const turn = o.after?.turn;
  if (turn === undefined) return;
  for (const id of await subagentsOf(o.home, o.session)) yield* shareOf(id, await reading(o.home, id), { turn, before: o.before });
}

/** Missing/reset counters are a limitation, never a zero row. Receipts survive a replay or a new worker.
 *  Awaited before the turn starts: the saved counter read here is the one the turn has not yet added to. */
type Turn = { completed: boolean; failed: boolean };
const failedUsage = (turn: Turn, message?: string): readonly Relayed[] => {
  if (turn.failed) return [];
  turn.failed = true;
  const unknown = turn.completed ? [] : [unknownUsage()];
  return message === undefined ? unknown : [...unknown, { type: 'relayed', events: [{ type: 'error', message }] }];
};
export const codexTurnUsage = async (o: { readonly home: string | null; readonly session: string | null; readonly model: string | null }): Promise<(events: AsyncIterable<ThreadEvent>) => AsyncGenerator<ThreadEvent | Relayed>> => {
  const before = o.session === null ? { total: EMPTY_USAGE, initial: EMPTY_USAGE, turn: '', current: true, model: null, ended: true } : await reading(o.home, o.session);
  const spent = await spentBefore(o.home, o.session);
  return async function* (events) {
    let session = o.session;
    const turn: Turn = { completed: false, failed: false };
    try {
      for await (const event of events) {
        if (event.type === 'thread.started') session = event.thread_id;
        if (event.type === 'turn.failed' || event.type === 'error') yield* failedUsage(turn);
        if (event.type !== 'turn.completed') { yield event; continue; }
        turn.completed = true;
        const after = await reading(o.home, session);
        yield completedUsage({ before, after, reported: event.usage, session, model: o.model });
        yield* subagentUsage({ home: o.home, session, after, before: spent });
      }
    } catch (cause) {
      // A non-zero SDK exit after turn.failed wraps the reason the vendor already gave.
      yield* failedUsage(turn, cause instanceof Error ? cause.message : String(cause));
    }
    if (!turn.completed && !turn.failed) yield unknownUsage();
  };
};
