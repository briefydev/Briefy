// The installed CLI's own plan mode in the chat. The CLI says its mode with every call, so nothing here keeps count of
// it: a chat taken up again while it was planning is read the same way.
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { OwnDoor } from './types.js';

export const PLAN_DONE = 'ExitPlanMode';
/** The two that begin and end it: they change nothing themselves. */
export const PLAN_TOOLS: ReadonlySet<string> = new Set(['EnterPlanMode', PLAN_DONE]);

/** The CLI asks leave for an edit while it plans, but for its own plan file, which it writes unasked. */
export const STILL_PLANNING = `you are in plan mode, so nothing is changed yet: put this change in your plan, and end with ${PLAN_DONE}, which asks the user.`;

const finished = z.object({ plan: z.string().trim().min(1), planFilePath: z.string().default('') });

/** The plan put to the person, whole: a yes lets the CLI leave plan mode, anything else keeps it there with their words. */
export const planned = async (own: OwnDoor, input: Record<string, unknown>): Promise<PermissionResult> => {
  const said = finished.safeParse(input);
  if (own.plan === undefined || !said.success) return { behavior: 'deny', message: `there is no plan to show the user: write it in the plan file first, then ${PLAN_DONE}` };
  const why = await own.plan(said.data.plan, said.data.planFilePath);
  return why === null ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: why };
};
