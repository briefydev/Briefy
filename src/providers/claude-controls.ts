// The installed CLI's enforcing callbacks, shared by the worker and whole chat harness.
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { BinaryControls } from './claude-protocol.js';

const permission = z.object({
  tool_name: z.string(), input: z.record(z.string(), z.unknown()), tool_use_id: z.string(), request_id: z.string(),
  mcp_server: z.object({ name: z.string(), source: z.string() }).optional(),
});
const hookInput = z.object({ hook_event_name: z.literal('PreToolUse'), session_id: z.string(), transcript_path: z.string(), cwd: z.string(), tool_name: z.string(), tool_input: z.unknown(), tool_use_id: z.string() }).loose();
const stopInput = z.object({ hook_event_name: z.literal('Stop'), session_id: z.string(), transcript_path: z.string(), cwd: z.string(), stop_hook_active: z.boolean() }).loose();
const afterInput = z.object({ hook_event_name: z.literal('PostToolUse'), session_id: z.string(), transcript_path: z.string(), cwd: z.string(), tool_name: z.string(), tool_input: z.unknown(), tool_response: z.unknown(), tool_use_id: z.string() }).loose();
type Matchers = NonNullable<Options['hooks']>['Stop'];
type Parse = (input: unknown) => Parameters<NonNullable<Matchers>[number]['hooks'][number]>[0];

/** **A hook the chat's harness sets, forwarded** under its own callback ids, apart from the tools' ones: a turn's end
 *  (`claude-checked.ts`) and a call's answer (`record-end.ts`, `measuredHook`). Only PreToolUse reached the installed CLI
 *  until 2026-12-03, so the after-call hooks never ran on it. Sent only where one is set: a worker sets none. */
const forwarded = (event: 'Stop' | 'PostToolUse', matchers: Matchers, parse: Parse): NonNullable<BinaryControls['hooks']> => (matchers === undefined || matchers.length === 0 ? {} : {
  [event]: matchers.map((matcher, index) => ({
    ...(matcher.matcher === undefined ? {} : { matcher: matcher.matcher }),
    ...(matcher.timeout === undefined ? {} : { timeout: matcher.timeout }),
    callbacks: Object.fromEntries(matcher.hooks.map((hook, i) => [`${event}-${String(index)}-${String(i)}`, async (input: unknown, signal: AbortSignal) => ({ ...await hook(parse(input), undefined, { signal }) })])),
  })),
});

/** Only servers registered by this host can answer on the SDK MCP control channel. */
export const claudeMcpReply = async (servers: NonNullable<BinaryControls['mcp']>, input: unknown, signal: AbortSignal): Promise<Readonly<Record<string, unknown>>> => {
  const r = z.object({ server_name: z.string(), message: z.object({ jsonrpc: z.literal('2.0'), method: z.string() }).loose() }).parse(input);
  const server = servers[r.server_name];
  if (server === undefined) throw new Error(`Unknown installed CLI MCP server: ${r.server_name}`);
  const reply = await server.message(r.message, signal);
  return { mcp_response: reply ?? { jsonrpc: '2.0', result: {}, id: 0 } };
};

/** Preserve ownership metadata; a configured server's name alone grants no trust. */
export const claudeControls = (options: Pick<Options, 'canUseTool' | 'hooks'>): BinaryControls => ({
  canUseTool: async (request, signal) => {
    const r = permission.parse(request);
    if (options.canUseTool === undefined) throw new Error('Installed CLI permissions require a gate.');
    return {
      ...await options.canUseTool(r.tool_name, r.input, {
        signal, toolUseID: r.tool_use_id, requestId: r.request_id,
        ...(r.mcp_server === undefined ? {} : { mcpServer: r.mcp_server }),
      }),
      toolUseID: r.tool_use_id,
    };
  },
  hooks: {
    PreToolUse: (options.hooks?.PreToolUse ?? []).map((matcher, index) => ({
      ...(matcher.matcher === undefined ? {} : { matcher: matcher.matcher }),
      callbacks: Object.fromEntries(matcher.hooks.map((hook, i) => [`worker-${String(index)}-${String(i)}`, async (input: unknown, signal: AbortSignal) => ({ ...await hook(hookInput.parse(input), undefined, { signal }) })])),
    })),
    ...forwarded('Stop', options.hooks?.Stop, (i) => stopInput.parse(i)),
    ...forwarded('PostToolUse', options.hooks?.PostToolUse, (i) => afterInput.parse(i)),
  },
});
