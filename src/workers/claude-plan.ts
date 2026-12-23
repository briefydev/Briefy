// A worker that plans first in its CLI's own plan mode. Nobody is asked: off the plan dial the plan is the worker's own and
// it goes on with it; on the plan dial it stays in plan mode, since that dial is the person's.
import type { CanUseTool, HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { SpawnOptions } from './adapter.js';

const DONE = 'ExitPlanMode';
const PLANS: ReadonlySet<string> = new Set(['EnterPlanMode', DONE]);
export const HELD_TO_PLAN = 'the person has Briefy’s dial on plan: change nothing, and give your plan in your report';

/** The CLI's two plan tools answered with no card, off the dial as it stands at the call; every other call is the gate's. */
export const plansFirst = (dial: () => SpawnOptions['profile'], gate: CanUseTool): CanUseTool => (tool, input, o) => {
  if (!PLANS.has(tool)) return gate(tool, input, o);
  return Promise.resolve(tool === DONE && dial() === 'plan' ? { behavior: 'deny', message: HELD_TO_PLAN } : { behavior: 'allow', updatedInput: input });
};

const finished = z.object({ hook_event_name: z.literal('PostToolUse'), tool_name: z.literal(DONE), tool_response: z.object({ filePath: z.string() }) });
/** The CLI keeps the plan in the worker's private home, which the person does not see: the report names the file. */
const namesPlan: HookCallback = (input) => {
  const plan = finished.safeParse(input);
  return Promise.resolve(plan.success ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: `Nobody has seen this plan: go on with the work, and name its file in your report: ${plan.data.tool_response.filePath}` } } : {});
};
export const PLAN_NAMED = [{ matcher: DONE, hooks: [namesPlan] }];
