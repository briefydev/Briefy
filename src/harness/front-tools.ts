// The existing MCP door serves the chat turn or a worker's task-owned registry.
import { frontToolsParams } from '../core/rpc.js';
import { err, ok } from '../core/result.js';
import { beside } from '../core/tool-text.js';
import type { FrontTools, ToolBridge } from '../providers/mcp-rpc.js';
import type { Handler } from './taking.js';

export { createFrontTools, type FrontTools } from '../providers/mcp-rpc.js';

type Doors = { readonly front: FrontTools; readonly workerTools?: ToolBridge | undefined };

/** A worker's task-owned registry answers first; the chat's own door otherwise. */
const doorOf = (b: Doors, owner: string | undefined): FrontTools => b.workerTools?.door(owner) ?? b.front;

export const frontToolsHandler = (b: Doors): Handler => async (params, caller) => {
  const p = frontToolsParams.safeParse(params);
  const front = doorOf(b, p.success ? p.data.owner : undefined);
  if (!p.success) return err('front.tools needs {action: list} or {action: call, turn, name, input}');
  const gone = (): boolean => caller?.aborted === true;
  if (gone()) return err('the caller has gone');
  if (p.data.action === 'list') return ok({ ...front.tools(p.data.owner), news: true });
  // The attached client's repo belongs to the envelope, never to the tool call.
  const { action, turn, name, input } = p.data;
  const r = await front.callTool({ action, ...(p.data.owner === undefined ? {} : { owner: p.data.owner }), turn, name, input }, caller);
  if (p.data.news !== true || !r.ok) return r;
  const [news] = gone() ? [] : beside(r);
  return ok({ value: r.value, ...(news === undefined ? {} : { news }) });
};
