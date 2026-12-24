// The installed CLI's enforcing callbacks, shared by the worker and whole chat harness.
import type { Options, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { BinaryControls, ClaudeProtocol } from './claude-protocol.js';
import { tryCatch } from '../core/result.js';

const permission = z.object({
  tool_name: z.string(), input: z.record(z.string(), z.unknown()), tool_use_id: z.string(), request_id: z.string(),
  mcp_server: z.object({ name: z.string(), source: z.string() }).optional(),
  decision_reason: z.string().optional(), decision_reason_type: z.string().optional(),
  permission_suggestions: z.array(z.unknown()).optional(), suppress_always_allow_rule: z.boolean().optional(),
});
/** What the CLI suggests a yes covers from then on, of the kinds that can hold for one session. A mode is the dial's to set,
 *  and the `projectSettings` file is committed with the work. */
const kept = { destination: z.enum(['session', 'localSettings', 'userSettings']) };
const suggestion = z.discriminatedUnion('type', [
  z.object({ type: z.literal('addRules'), behavior: z.literal('allow'), rules: z.array(z.object({ toolName: z.string(), ruleContent: z.string().min(1).optional() })).min(1), ...kept }),
  z.object({ type: z.literal('addDirectories'), directories: z.array(z.string()).min(1), ...kept }),
]);
export const suggestedIn = (suggested: readonly unknown[] = []): PermissionUpdate[] => suggested.flatMap((s): PermissionUpdate[] => {
  const read = suggestion.safeParse(s);
  if (!read.success) return [];
  if (read.data.type === 'addDirectories') return [read.data];
  const rules = read.data.rules.map(({ toolName, ruleContent }) => ({ toolName, ...(ruleContent === undefined ? {} : { ruleContent }) }));
  return [{ ...read.data, rules }];
});
/** Those suggestions as they are sent back for this session alone, on which the CLI writes no file. */
export const forSession = (updates: readonly PermissionUpdate[]): PermissionUpdate[] => updates.map((u) => ({ ...u, destination: 'session' }));
/** What the CLI says of a call it asks leave for. The SDK's own type leaves the reason's kind out. */
export type CliAsk = Parameters<NonNullable<Options['canUseTool']>>[2] & { readonly decisionReasonType?: string };
const hookInput = z.object({ hook_event_name: z.literal('PreToolUse'), session_id: z.string(), transcript_path: z.string(), cwd: z.string(), tool_name: z.string(), tool_input: z.unknown(), tool_use_id: z.string() }).loose();
const afterInput = z.object({ hook_event_name: z.literal('PostToolUse'), session_id: z.string(), transcript_path: z.string(), cwd: z.string(), tool_name: z.string(), tool_input: z.unknown(), tool_response: z.unknown(), tool_use_id: z.string() }).loose();
const elicitation = z.object({ request_id: z.string(), mcp_server_name: z.string(), message: z.string(), mode: z.enum(['form', 'url']).optional(), url: z.string().optional(), requested_schema: z.record(z.string(), z.unknown()).optional() });
type Matchers = NonNullable<Options['hooks']>['PostToolUse'];

/** **The after-call hook the chat's harness sets, forwarded** (`claude-own.ts measuredHook`) under its own callback ids,
 *  apart from the tools' ones: only PreToolUse reached the installed CLI, so it never ran there. Sent only where one is
 *  set: a worker sets none. */
const afterCall = (matchers: Matchers): NonNullable<BinaryControls['hooks']> => (matchers === undefined || matchers.length === 0 ? {} : {
  PostToolUse: matchers.map((matcher, index) => ({
    ...(matcher.matcher === undefined ? {} : { matcher: matcher.matcher }),
    ...(matcher.timeout === undefined ? {} : { timeout: matcher.timeout }),
    callbacks: Object.fromEntries(matcher.hooks.map((hook, i) => [`PostToolUse-${String(index)}-${String(i)}`, async (input: unknown, signal: AbortSignal) => ({ ...await hook(afterInput.parse(input), undefined, { signal }) })])),
  })),
});

/** A permission mode as the CLI says it back, in an answer or on a hook: `manual` is its `default`. */
export const modeSaid = (mode: string): string => (mode === 'manual' ? 'default' : mode);
/** Said for a CLI Briefy cannot put in a mode. */
export const TAKES_NONE = 'it takes none from Briefy';
/** Null where an open CLI took `mode`, by its own answer; else why not, in its own words. It throws where the CLI does not run. */
export const takesMode = async (protocol: Pick<ClaudeProtocol, 'control' | 'alive'>, mode: string): Promise<string | null> => {
  const said = await tryCatch(() => protocol.control({ subtype: 'set_permission_mode', mode }));
  if (!said.ok && !protocol.alive) throw said.error;
  if (!said.ok) return said.error.message;
  return said.value['mode'] === modeSaid(mode) ? null : `it is in ${String(said.value['mode'])} mode`;
};

export const claudeHookReply = async (hooks: BinaryControls['hooks'], input: unknown, signal: AbortSignal): Promise<Readonly<Record<string, unknown>>> => {
  const hook = z.object({ callback_id: z.string(), input: z.unknown() }).parse(input);
  const callback = Object.values(hooks ?? {}).flat().map((m) => m.callbacks[hook.callback_id]).find((f) => f !== undefined);
  if (callback === undefined) throw new Error(`Unknown installed CLI hook: ${hook.callback_id}`);
  return callback(hook.input, signal);
};

/** Only servers registered by this host can answer on the SDK MCP control channel. */
export const claudeMcpReply = async (servers: NonNullable<BinaryControls['mcp']>, input: unknown, signal: AbortSignal): Promise<Readonly<Record<string, unknown>>> => {
  const r = z.object({ server_name: z.string(), message: z.object({ jsonrpc: z.literal('2.0'), method: z.string() }).loose() }).parse(input);
  const server = servers[r.server_name];
  if (server === undefined) throw new Error(`Unknown installed CLI MCP server: ${r.server_name}`);
  const reply = await server.message(r.message, signal);
  return { mcp_response: reply ?? { jsonrpc: '2.0', result: {}, id: 0 } };
};

/** Preserve ownership metadata; a configured server's name alone grants no trust. */
export const claudeControls = (options: Pick<Options, 'canUseTool' | 'hooks' | 'onElicitation'>): BinaryControls => ({
  canUseTool: async (request, signal) => {
    const r = permission.parse(request);
    if (options.canUseTool === undefined) throw new Error('Installed CLI permissions require a gate.');
    const asked: CliAsk = {
      signal, toolUseID: r.tool_use_id, requestId: r.request_id,
      ...(r.mcp_server === undefined ? {} : { mcpServer: r.mcp_server }),
      ...(r.decision_reason === undefined ? {} : { decisionReason: r.decision_reason }),
      ...(r.decision_reason_type === undefined ? {} : { decisionReasonType: r.decision_reason_type }),
      suggestions: suggestedIn(r.permission_suggestions), suppressAlwaysAllowRule: r.suppress_always_allow_rule === true,
    };
    return { ...await options.canUseTool(r.tool_name, r.input, asked), toolUseID: r.tool_use_id };
  },
  elicit: async (request, signal) => {
    const r = elicitation.parse(request);
    const said = await options.onElicitation?.({ serverName: r.mcp_server_name, message: r.message, ...(r.mode === undefined ? {} : { mode: r.mode }), ...(r.url === undefined ? {} : { url: r.url }), ...(r.requested_schema === undefined ? {} : { requestedSchema: r.requested_schema }) }, { signal, requestId: r.request_id });
    return { ...said ?? { action: 'decline' } };
  },
  hooks: {
    PreToolUse: (options.hooks?.PreToolUse ?? []).map((matcher, index) => ({
      ...(matcher.matcher === undefined ? {} : { matcher: matcher.matcher }),
      callbacks: Object.fromEntries(matcher.hooks.map((hook, i) => [`worker-${String(index)}-${String(i)}`, async (input: unknown, signal: AbortSignal) => ({ ...await hook(hookInput.parse(input), undefined, { signal }) })])),
    })),
    ...afterCall(options.hooks?.PostToolUse),
  },
});
