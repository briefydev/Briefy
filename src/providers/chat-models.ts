// A chat's calls summed by the model it was on. Every vendor's count is turned into the same three numbers first: tokens
// sent anew, tokens read from the cache, and tokens written back.
import type { ChatCall, ChatUsageStore } from '../memory/chat-usage.js';
import { CHAT_CALLS } from '../core/budgets.js';
import { countedAs } from '../core/model-said.js';
import { mapErr, ok, type Result } from '../core/result.js';
import { chatUsageParams, type ChatModelRow, type ChatUsageResult } from '../core/rpc.js';
import { costUsd } from './models.js';

/** The paths whose vendor counts cached tokens beside `input`; every other path's `input` already holds them. */
const CACHE_APART: ReadonlySet<string> = new Set(['claude-session', 'claude-binary', 'anthropic-api']);
const cacheApart = (path: string): boolean => CACHE_APART.has(path.split(':')[0] ?? path);

type Tokens = Pick<ChatModelRow, 'sent' | 'cached' | 'output'>;
const tokensOf = ({ path, usage }: ChatCall): Tokens => {
  if (usage === null) return { sent: 0, cached: 0, output: 0 };
  const { input, output, cacheRead, cacheWrite } = usage;
  if (usage.cacheKnown === false) return { sent: input, cached: null, output };
  return { sent: cacheApart(path) ? input + cacheWrite : Math.max(0, input - cacheRead), cached: cacheRead, output };
};

/** What a call's tokens cost at `model`'s API price: null with no price, or where the count leaves the cache unsaid. */
const listPrice = (model: string, { usage }: ChatCall): number | null =>
  usage?.cacheKnown === false ? null : costUsd(model, usage ?? { input: 0, output: 0, cacheRead: 0 });
const plus = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);

const joined = (row: ChatModelRow, call: ChatCall, untold: number): ChatModelRow => {
  const t = tokensOf(call);
  return {
    ...row, calls: row.calls + 1, untold: row.untold + untold, sent: row.sent + t.sent, output: row.output + t.output,
    cached: plus(row.cached, t.cached), costUsd: row.costUsd + call.costUsd, listUsd: plus(row.listUsd, listPrice(row.model, call)),
  };
};

/** The model a ledger row is counted under. A call's only row is the chat's model's, whatever dated name its vendor
 *  served it as; a call split by model, or one that asked for no model by name, goes by what answered. */
const modelOf = (call: ChatCall, rows: number): string => (rows > 1 && call.served !== '' ? call.served : countedAs(call.model, call.served));

/** Said whole and nothing in it: an answer no model was asked for, as the CLI's own `/usage`. */
const usedNothing = ({ whole, usage: u }: ChatCall): boolean => whole && u !== null && u.cacheKnown !== false && u.input + u.output + u.cacheRead + u.cacheWrite === 0;

/** One row a model and whose calls they were, in the order each was first used. A call's untold tokens count once. */
export const chatByModel = (all: readonly ChatCall[]): readonly ChatModelRow[] => {
  const calls = all.filter((call) => !usedNothing(call));
  const rows = new Map<string, ChatModelRow>(), parts = new Map<string, number>(), told = new Set<string>();
  for (const { id } of calls) parts.set(id, (parts.get(id) ?? 0) + 1);
  for (const call of calls) {
    const model = modelOf(call, parts.get(call.id) ?? 1), key = JSON.stringify([call.mine, call.path, model]);
    rows.set(key, joined(rows.get(key) ?? { path: call.path, model, mine: call.mine, calls: 0, untold: 0, sent: 0, cached: 0, output: 0, costUsd: 0, listUsd: 0 }, call, call.whole || told.has(call.id) ? 0 : 1));
    told.add(call.id);
  }
  return [...rows.values()];
};

/** What `chat.usage` answers: the newest calls, or every one when `all` was asked. */
export const chatUsageSaid = (store: ChatUsageStore, chat: { readonly repo: string; readonly start: Parameters<ChatUsageStore['chatUsage']>[1] }, params: unknown): Result<ChatUsageResult, string> => {
  const all = chatUsageParams.safeParse(params ?? {}).data?.all === true;
  const read = mapErr(store.chatUsage(chat.repo, chat.start, all ? Number.MAX_SAFE_INTEGER - 1 : CHAT_CALLS), (e) => e.message);
  if (!read.ok) return read;
  return ok(read.value === null ? { rows: null, newest: null } : { rows: [...chatByModel(read.value.calls)], newest: read.value.older ? CHAT_CALLS : null });
};
