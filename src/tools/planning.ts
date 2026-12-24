// **While the chat's own CLI is in its plan mode**, Briefy's side of it holds to that mode too: Briefy's tools change no
// file and hand out no work that would, and a command of the CLI's is decided as it is with the dial at plan.
import { nobodyAskedFor } from '../harness/never.js';
import type { HarnessAsk, OwnCall } from '../providers/types.js';
import { tools } from './index.js';
import type { ToolContext } from './types.js';
import { asksFirst } from './weighed.js';

/** Whether this call to a tool of Briefy's would change something: it waits until the plan is agreed. */
export const heldInPlan = async (name: string, input: unknown, ctx: ToolContext): Promise<boolean> => {
  const tool = tools().get(name);
  if (tool === undefined) return false;
  const permission = await tool.permissionOf(input, ctx);
  return permission === 'write' || permission === 'outward' || tool.changesFiles?.(input) === true;
};

/** The turn a call of the CLI's is decided in while it plans, or why it is not run: where nobody is asked, a command that
 *  does more than look has no card to wait on. */
export const plannedTurn = async (call: OwnCall, ctx: ToolContext, { planning }: HarnessAsk): Promise<ToolContext | string> => {
  if (planning === undefined) return ctx;
  if (!nobodyAskedFor(ctx.tasks.profile())) return { ...ctx, tasks: { ...ctx.tasks, profile: () => 'plan' } };
  return call.kind === 'shell' && (await asksFirst(call, ctx)) ? planning : ctx;
};
