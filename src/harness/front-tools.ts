// The existing MCP door serves the chat turn or a worker's task-owned registry.
import { frontToolsParams } from '../core/rpc.js';
import { err, ok } from '../core/result.js';
import type { FrontTools, ToolBridge } from '../providers/mcp-rpc.js';
import type { Handler } from './taking.js';

export { createFrontTools, type FrontTools } from '../providers/mcp-rpc.js';

type Doors = { readonly front: FrontTools; readonly workerTools?: ToolBridge | undefined; readonly tasks: { readonly ownCalls: () => boolean } };

/** A worker's task-owned registry answers whatever the switch: a plan worker runs the installed CLI either way. The
 *  chat's own door only with own calls on; null where neither is open. */
const doorOf = (b: Doors, owner: string | undefined): FrontTools | null => b.workerTools?.door(owner) ?? (b.tasks.ownCalls() ? b.front : null);

export const frontToolsHandler = (b: Doors): Handler => async (params, caller) => {
  const p = frontToolsParams.safeParse(params);
  const front = doorOf(b, p.success ? p.data.owner : undefined);
  if (front === null) return err('chat tools are off for this folder');
  if (!p.success) return err('front.tools needs {action: list} or {action: call, turn, name, input}');
  if (caller?.aborted === true) return err('the caller has gone');
  if (p.data.action === 'list') return ok(front.tools(p.data.owner));
  // The attached client's repo belongs to the envelope, never to the tool call.
  const { action, turn, name, input } = p.data;
  return await front.callTool({ action, ...(p.data.owner === undefined ? {} : { owner: p.data.owner }), turn, name, input }, caller);
};
