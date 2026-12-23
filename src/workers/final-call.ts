// **Briefy rules on the call that runs.** A hook of yours may change a call after it was ruled on, so what will run is ruled
// on again: while such a hook is in play every call but the CLI's own report asks (`worker-setup.ts stillAsks`), which
// brings it to the permission callback as it will run.
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';

/** The CLI's own report of its turn, which changes nothing a rule could protect. */
export const REPORTS: ReadonlySet<string> = new Set(['ReportFindings', 'TodoWrite', 'StructuredOutput']);
/** **The tools that reach nothing themselves**: the CLI runs each without asking (measured on 2.1.356, but its task list's,
 *  which it did not offer), and every call one leads to is ruled on in its turn. So one is not made a card of here. */
const INWARD: ReadonlySet<string> = new Set(['Agent', 'Task', 'Skill', 'ToolSearch', 'TaskStop', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate']);

/** Whether `tool` is one of `servers`' (`mcp__<name>`), whose tools Briefy allowed whole. */
const isOf = (tool: string, servers: readonly string[]): boolean => servers.some((server) => tool.startsWith(`${server}__`));

/** `gate`, the permission callback, with each call put to `refuse` as it will run while `rewrites` says a hook of yours may
 *  have changed it. One that would not have asked without that hook then runs, with no card. */
export const ruledAgain = (gate: CanUseTool, o: { readonly refuse: (tool: string, input: unknown, id: string) => Promise<string | null>; readonly rewrites: () => boolean; readonly allowed: readonly string[] }): CanUseTool =>
  async (tool, input, options) => {
    if (!o.rewrites()) return gate(tool, input, options);
    const refusal = await o.refuse(tool, input, options.toolUseID);
    if (refusal !== null) return { behavior: 'deny', message: refusal };
    return INWARD.has(tool) || isOf(tool, o.allowed) ? { behavior: 'allow', updatedInput: input } : gate(tool, input, options);
  };
