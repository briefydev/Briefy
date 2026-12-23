// **Briefy rules on the call that runs.** A hook of yours may change a call after it was ruled on, so what will run is ruled
// on again: while such a hook is in play, each call that reaches a file, a site or a server asks (`worker-setup.ts
// stillAsks`), which brings it to the permission callback as it will run.
import type { CanUseTool, HookCallback, PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk';
import { isDeepStrictEqual } from 'node:util';

/** Why Briefy's hook refused the call, or null where it did not. */
const refusedBy = (said: Awaited<ReturnType<HookCallback>>): string | null => {
  const answer = 'hookSpecificOutput' in said ? said.hookSpecificOutput : undefined;
  return answer?.hookEventName === 'PreToolUse' && answer.permissionDecision === 'deny' ? (answer.permissionDecisionReason ?? 'refused') : null;
};

/** `rule` and `gate` as one: the hook that rules on each call as it is asked, and the permission callback, which first
 *  puts to that same rule any call that reaches it changed. Calls are remembered only while `rewrites` says one may be. */
export const ruledTwice = (rule: HookCallback, gate: CanUseTool, rewrites: () => boolean): { readonly rule: HookCallback; readonly gate: CanUseTool } => {
  const ruled = new Map<string, PreToolUseHookInput>();
  return {
    rule: (input, id, options) => {
      if (input.hook_event_name === 'PreToolUse' && rewrites()) ruled.set(input.tool_use_id, input);
      return rule(input, id, options);
    },
    gate: async (tool, input, options) => {
      const was = ruled.get(options.toolUseID);
      ruled.delete(options.toolUseID);
      if (was !== undefined && !isDeepStrictEqual(was.tool_input, input)) {
        const refusal = refusedBy(await rule({ ...was, tool_input: input }, options.toolUseID, { signal: options.signal }));
        if (refusal !== null) return { behavior: 'deny', message: refusal };
      }
      return gate(tool, input, options);
    },
  };
};
