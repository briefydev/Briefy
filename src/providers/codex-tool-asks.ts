// **An MCP tool call's approval, in whichever shape the running Codex asks it.** Codex 0.163.0 asks a question of the
// call's item (`item/tool/requestUserInput`, each question `mcp_tool_call_approval_<call>` with an `Allow` option,
// measured 2026-11-16, `workers/native-asks.ts`). From 0.166.0 it asks through the server's elicitation instead
// (`mcpServer/elicitation/request`, `_meta.codex_approval_kind` `mcp_tool_call`, measured in `codex-own.ts`), which names
// the server and the arguments (`_meta.tool_params`) but not the item; 0.177.1 holds no trace of the question form. The
// shape is read off the request itself, so one reader answers every version, and the chat and the worker share it.
import { isDeepStrictEqual } from 'node:util';
import { isObject } from '../core/schema.js';
import { list } from './command-actions.js';

type Params = Readonly<Record<string, unknown>>;
type Reply = Params | null;

/** The question a tool call is asked as on 0.163.0, its call id after it; and the option that lets it run. */
const QUESTION = 'mcp_tool_call_approval_';
const ALLOW = 'Allow';
export const QUESTION_ASK = 'item/tool/requestUserInput';
const SERVER_ASK = 'mcpServer/elicitation/request';

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A tool call's approval questions, every one of them; none where any question is something else. */
const questionsOf = (p: Params): readonly string[] => {
  const questions = list(p['questions']);
  const tools = questions.filter((q) => text(q['id']).startsWith(QUESTION) && list(q['options']).some((option) => option['label'] === ALLOW));
  return tools.length > 0 && tools.length === questions.length ? tools.map((q) => text(q['id'])) : [];
};

/** The started call an elicitation is about: of `server`, with these arguments, and of one tool only — where calls of
 *  different tools could be it, it is none. */
const callAsked = (open: Iterable<readonly [string, Params]>, server: string, args: unknown): string | null => {
  const could = [...open].filter(([, item]) => item['server'] === server && isDeepStrictEqual(item['arguments'], args));
  return new Set(could.map(([, item]) => item['tool'])).size === 1 ? could[0]?.[0] ?? null : null;
};

/** One tool call's approval: the item it is about, null where that cannot be read, and the reply that lets it run or
 *  refuses it. A question form has no refusal of its own: no reply is an error, which the CLI reads as cancelled. */
export type ToolAsk = { readonly item: string | null; readonly reply: (refused: string | null) => Reply };

/** The request as a tool call's approval, matched against the `mcpToolCall` items started and not yet answered; null
 *  where it is no such approval, which each caller refuses as it refuses any other request. */
export const toolAskOf = (method: string, p: Params, open: Iterable<readonly [string, Params]>): ToolAsk | null => {
  if (method === QUESTION_ASK) {
    const asked = questionsOf(p);
    return asked.length === 0 ? null : { item: text(p['itemId']) || null, reply: (refused) => (refused === null ? { answers: Object.fromEntries(asked.map((id) => [id, { answers: [ALLOW] }])) } : null) };
  }
  const meta = isObject(p['_meta']) ? p['_meta'] : {};
  if (method !== SERVER_ASK || meta['codex_approval_kind'] !== 'mcp_tool_call') return null;
  return { item: callAsked(open, text(p['serverName']), meta['tool_params']), reply: (refused) => ({ action: refused === null ? 'accept' : 'decline', content: null, _meta: null }) };
};
