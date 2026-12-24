// The existing MCP door serves the chat turn or a worker's task-owned registry.
import { frontToolsParams } from '../core/rpc.js';
import { err, ok, type Result } from '../core/result.js';
import type { FrontTools, ToolBridge } from '../providers/mcp-rpc.js';
import type { ToolAnswer } from '../providers/types.js';
import type { Handler } from './taking.js';

export { createFrontTools, type FrontTools } from '../providers/mcp-rpc.js';

type Doors = { readonly front: FrontTools; readonly workerTools?: ToolBridge | undefined };

/** A worker's task-owned registry answers first; the chat's own door otherwise. */
const doorOf = (b: Doors, owner: string | undefined): FrontTools => b.workerTools?.door(owner) ?? b.front;

/** A call's answer with the news beside it: none once the caller has gone, which would never read it. */
const withNews = (r: ToolAnswer, caller: AbortSignal | undefined): Result<unknown, string> =>
  (r.ok ? ok({ value: r.value, news: caller?.aborted === true ? undefined : r.news?.() }) : r);

export const frontToolsHandler = (b: Doors): Handler => async (params, caller) => {
  const p = frontToolsParams.safeParse(params);
  const front = doorOf(b, p.success ? p.data.owner : undefined);
  if (!p.success) return err('front.tools needs {action: list} or {action: call, turn, name, input}');
  if (caller?.aborted === true) return err('the caller has gone');
  if (p.data.action === 'list') return ok({ ...front.tools(p.data.owner), news: true });
  // The attached client's repo belongs to the envelope, never to the tool call.
  const { action, turn, name, input } = p.data;
  const r = await front.callTool({ action, ...(p.data.owner === undefined ? {} : { owner: p.data.owner }), turn, name, input }, caller);
  return p.data.news === true ? withNews(r, caller) : r;
};
